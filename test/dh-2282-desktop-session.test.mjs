// DH-2282: the Claude Code desktop app runs Claude Code as a program named by its version, in a `remote/ccd-cli`
// folder. agentSession (src/agent-session.mjs) and the session-start hook's --forget walk recognise it by that place on
// disk, and by nothing else.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { agentSession } from '../src/agent-session.mjs';
import { TEST_TMP } from './temp-root.mjs';

const HOOK = path.resolve(import.meta.dirname, '../components/core/hooks/session-start.mjs');
const tmp = (name) => fs.mkdtempSync(path.join(TEST_TMP, `hb-desktop-${name}-`));

// A process tree under a fake /proc: each entry [pid, ppid, argv, start time, name] (start time is stat field 22; the
// name, stat's second field, defaults to the program's base name).
function fakeProc(chain) {
  const root = tmp('proc');
  for (const [pid, ppid, argv, start, name = path.basename(argv[0])] of chain) {
    fs.mkdirSync(path.join(root, String(pid)));
    fs.writeFileSync(path.join(root, String(pid), 'cmdline'), `${argv.join('\0')}\0`);
    fs.writeFileSync(path.join(root, String(pid), 'stat'), `${pid} (${name}) ${['S', String(ppid), ...Array(17).fill('0'), String(start)].join(' ')} 0 0\n`);
  }
  return root;
}
const seam = (root) => ({ NODE_TEST_CONTEXT: 'child', HB_PROC_ROOT: root, HB_PROC_START: '300' });
const session = (root) => agentSession({ env: seam(root), isTty: () => false });

// As measured on WSL: the chat's program, started by the app's server, under the WSL relay.
const CCD = '/home/u/.claude/remote/ccd-cli/2.1.347-9e92439a59d6';
const desktopTree = (program = CCD, argv = [program], command = ['bash', '-c', 'hb x']) => fakeProc([
  [300, 200, command, 9],
  [200, 150, argv, 777, '2.1.347-9e92439'],
  [150, 100, ['/home/u/.claude/remote/srv/0a1b2c/server'], 7, 'server'],
  [100, 50, ['/init'], 5, 'Relay(150)'], [50, 2, ['/init'], 4, 'SessionLeader'], [2, 1, ['/init'], 2, 'init-systemd(Ub'],
]);

test('a desktop app chat is the agent session: its remote/ccd-cli program gives pid and start', () => {
  assert.deepEqual(session(desktopTree()), { pid: 200, start: '777' });
});

test('only a program directly in remote/ccd-cli counts, never a path in its arguments', () => {
  assert.equal(session(desktopTree('/home/u/tools/2.1.347-9e92439a59d6')), null);
  assert.equal(session(desktopTree('/home/u/ccd-cli/2.1.347-9e92439a59d6')), null);
  assert.equal(session(desktopTree('node', ['node', '/home/u/script.js', CCD])), null);
});

// flock and setsid: DH-2860.
for (const command of [['bash', '-c', 'hb x'], ['flock', '/tmp/hb.lock', 'hb', 'x'], ['setsid', '--wait', 'hb', 'x']]) {
  test(`the session-start hook with --forget clears a desktop chat's mark behind ${command[0]}`, () => {
    const home = tmp('home');
    const mark = path.join(home, '.hornbook/sessions/200-777.json');
    fs.mkdirSync(path.dirname(mark), { recursive: true });
    fs.writeFileSync(mark, '{}\n');
    const env = { PATH: process.env.PATH, ...seam(desktopTree(CCD, [CCD], command)), HB_HOME: home, CLAUDE_PROJECT_DIR: tmp('project') };
    const forget = spawnSync(process.execPath, [HOOK, '--forget'], { encoding: 'utf8', env, windowsHide: true, timeout: 10000 });
    assert.deepEqual([forget.status, forget.stdout, forget.stderr], [0, '', '']);
    assert.equal(fs.existsSync(mark), false);
  });
}
