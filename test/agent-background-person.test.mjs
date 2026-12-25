// DH-2974: a command under a person's name that an agent left in the background is refused, although no agent is found
// above it any more (personNameRefusal in src/agent-session.mjs). The process trees and chat ids are invented.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import tty from 'node:tty';
import { guardActor } from '../bin/hb-gates.mjs';
import { agentSession, forgetLeftChat, personNameRefusal } from '../src/agent-session.mjs';
import { TEST_TMP } from './temp-root.mjs';

const tmp = (name) => fs.mkdtempSync(path.join(TEST_TMP, `hb-background-${name}-`));
const project = tmp('project');
// Each entry [pid, ppid, argv]; the walk starts at 300.
function tree(...chain) {
  const root = tmp('proc');
  for (const [pid, ppid, argv] of chain) {
    fs.mkdirSync(path.join(root, String(pid)));
    fs.writeFileSync(path.join(root, String(pid), 'cmdline'), `${argv.join('\0')}\0`);
    fs.writeFileSync(path.join(root, String(pid), 'stat'), `${pid} (${path.basename(argv[0])}) S ${ppid} ${'0 '.repeat(17)}9 0 0\n`);
  }
  return root;
}
const INIT = [1, 0, ['/sbin/init']];
const ORPHAN = tree([300, 1, ['bash']], INIT);
const DESKTOP_ORPHAN = tree([300, 1, ['/usr/lib/systemd/systemd', '--user']], INIT);
const SCRIPT = tree([300, 250, ['bash']], [250, 1, ['node', 'script.mjs']], INIT);
const SCRIPT_IN_CHAT = tree([300, 250, ['bash']], [250, 200, ['node', 'script.mjs']], [200, 1, ['claude']], INIT);
const CHATS = [{ CLAUDE_CODE_SESSION_ID: 'chat-id-7f3a' }, { CODEX_SESSION_ID: 'chat-id-7f3a' }, { CODEX_THREAD_ID: 'chat-id-7f3a' }];
const [CHAT] = CHATS;
const seam = (root, extra) => ({ NODE_TEST_CONTEXT: 'child', HB_PROC_ROOT: root, HB_PROC_START: '300', ...extra });
const REFUSED = "hb: an agent session cannot act under a person's name; show the person this line to type: ";

function refusal(root, { chat = {}, tty = false, as = 'human:pat', extra } = {}) {
  const env = seam(root, { ...chat, ...extra }), isTty = () => tty;
  return personNameRefusal({ command: ['settings', 'task-size', 'large', '--as', as], name: 'settings', session: agentSession({ env, isTty }), project, env, isTty });
}

test('an agent\'s background command under a person\'s name is refused with the line to type', () => {
  for (const root of [ORPHAN, DESKTOP_ORPHAN, SCRIPT]) {
    for (const chat of CHATS) assert.equal(refusal(root, { chat }), `${REFUSED}hb settings task-size large --as human:pat`);
  }
});

test('the command itself is refused before it writes anything, and never prints the chat\'s id', () => {
  const fresh = tmp('fresh');
  const env = { ...process.env, HB_HOME: tmp('home'), ...seam(ORPHAN, CHAT) };
  const res = spawnSync(process.execPath, [path.resolve(import.meta.dirname, '../bin/hb.mjs'), 'init', '--as', 'human:pat', '--project', fresh], { encoding: 'utf8', env, windowsHide: true, timeout: 60000 });
  assert.equal(res.status, 1, res.stdout + res.stderr);
  assert.ok(res.stderr.startsWith(`${REFUSED}hb init --as human:pat --project `), res.stderr);
  assert.doesNotMatch(res.stdout + res.stderr, /chat-id-7f3a/);
  assert.deepEqual(fs.readdirSync(fresh), []);
});

test('a person is not disturbed: a terminal with or without the chat\'s variables, and a script without them', () => {
  for (const root of [ORPHAN, SCRIPT]) {
    assert.equal(refusal(root, { chat: CHAT, tty: true }), null);
    assert.equal(refusal(root, { tty: true }), null);
    assert.equal(refusal(root), null);
  }
});

test('a script with an agent above it, an agent\'s own name and a workflow step pass as before', () => {
  assert.equal(refusal(SCRIPT_IN_CHAT, { chat: CHAT }), null);
  assert.equal(refusal(ORPHAN, { chat: CHAT, as: 'claude:x' }), null);
  assert.equal(refusal(ORPHAN, { chat: CHAT, extra: { HB_READONLY: '1' } }), null);
});

test('the commands that a person\'s command at such a terminal starts without one pass too', () => {
  const left = (root, tty) => {
    const env = seam(root, Object.assign({}, ...CHATS));
    forgetLeftChat(agentSession({ env, isTty: () => tty }), env, () => tty);
    return { env, ids: Object.values(env).filter((v) => v === 'chat-id-7f3a').length };
  };
  const person = left(ORPHAN, true);
  assert.equal(person.ids, 0);
  assert.equal(refusal(ORPHAN, { extra: person.env }), null);
  // An agent's own commands keep the ids: in the background, and under a script in the chat.
  assert.deepEqual([left(ORPHAN, false).ids, left(SCRIPT_IN_CHAT, true).ids], [3, 3]);
});

test('hb forgets the left ids before a command does its work; hb start still sees them', (t) => {
  const given = seam(ORPHAN, CHAT), saved = Object.keys(given).map((name) => [name, process.env[name]]);
  t.after(() => { for (const [name, value] of saved) if (value === undefined) delete process.env[name]; else process.env[name] = value; });
  t.mock.method(tty, 'isatty', () => true);
  for (const [name, id] of [['start', 'chat-id-7f3a'], ['pump', undefined]]) {
    Object.assign(process.env, given);
    guardActor(project, name, [name, '--as', 'human:pat']);
    assert.equal(process.env.CLAUDE_CODE_SESSION_ID, id, name);
  }
});
