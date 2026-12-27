// DH-1987: the read guard, which Claude workflow steps load, refuses a find from the root folder without -xdev or -mount, because
// it crosses into mounted drives (/mnt/c under WSL) and can hold a step open long after its answer. DH-2207: it also refuses a
// find from the home folder or a folder above it, -xdev or not, which reads every project and run record on the machine.
// DH-2211: a find from / is refused with -xdev or -mount too, and no refusal suggests a find from /.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

const REPO = path.resolve(import.meta.dirname, '..');
const PLUGIN = path.join(REPO, 'components/hb-read-guard');
const HOOKS = JSON.parse(fs.readFileSync(path.join(PLUGIN, 'hooks/hooks.json'), 'utf8')).hooks.PreToolUse;
const bash = HOOKS.find((g) => g.matcher === 'Bash');

const HOME = '/home/someone';
const PROJECT = `${HOME}/project`;

// Runs the program a hook for Bash names, hooks.json's unless told otherwise, as Claude Code would, with a fixed home folder.
function run(input, group = bash) {
  assert.ok(group, 'the read guard\'s hooks.json names no Bash program');
  const { command, args } = group.hooks[0];
  assert.equal(command, 'node');
  const argv = args.map((a) => a.replace('${CLAUDE_PLUGIN_ROOT}', PLUGIN).replace('${CLAUDE_PROJECT_DIR}', REPO));
  return spawnSync(process.execPath, argv, { input, encoding: 'utf8', windowsHide: true, env: { ...process.env, HOME } });
}
const call = (command, group) => run(JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Bash', cwd: PROJECT, tool_input: { command } }), group);

function assertDenies(res, command) {
  assert.equal(res.status, 0, res.stderr);
  assert.notEqual(res.stdout, '', `no refusal for ${command}`);
  const out = JSON.parse(res.stdout).hookSpecificOutput;
  assert.equal(out.hookEventName, 'PreToolUse');
  assert.equal(out.permissionDecision, 'deny', command);
  assert.match(out.permissionDecisionReason, /-xdev/);
  assert.match(out.permissionDecisionReason, /folder/);
  assertNoRootHint(out.permissionDecisionReason);
}
// A suggestion of a find that starts at / itself, such as `find / -xdev -name x`.
function assertNoRootHint(reason) {
  assert.doesNotMatch(reason, /find \/+(\s|`|$)/, reason);
}
function assertDeniesHome(command) {
  const res = call(command);
  assert.equal(res.status, 0, res.stderr);
  assert.notEqual(res.stdout, '', `no refusal for ${command}`);
  const out = JSON.parse(res.stdout).hookSpecificOutput;
  assert.equal(out.permissionDecision, 'deny', command);
  assert.match(out.permissionDecisionReason, /home folder/);
  assert.ok(out.permissionDecisionReason.includes(`find ${PROJECT} -name x`), out.permissionDecisionReason);
  assertNoRootHint(out.permissionDecisionReason);
}
function assertSilent(res, what) {
  assert.equal(res.status, 0, res.stderr);
  assert.equal(res.stdout, '', `refused ${what}`);
}

test('a find of the whole disk is refused, -xdev or not, with a reason naming -xdev and the project folder', () => {
  for (const command of ['find / -name x', 'ls; find / -name x', 'rtk find / -name x', 'hb-rtk find / -name x', 'echo $(find / -name x)',
    'ls && find / -name x | head -3', 'find / -path /proc -prune -o -type d -name "archon*" -print 2>/dev/null | head -3',
    'find -L / -name x', 'find "/" -name x', 'cat <<EOF\nfind / -name x\nEOF', 'find / -xdev -name x', 'find / -mount -name x',
    'find -L / -xdev -name x', 'find /. -xdev -name x']) assertDenies(call(command), command);
  const reason = JSON.parse(call('find / -xdev -name x').stdout).hookSpecificOutput.permissionDecisionReason;
  assert.ok(reason.includes(`find ${PROJECT} -name x`), reason);
});

test('any other find, find / only mentioned in quotes, and malformed input are not refused', () => {
  for (const command of ['find . -name x', 'find /etc -name x', 'find /usr -name x', `find ${PROJECT} -name x`, 'echo "find / -name x"',
    "echo 'ls; find / -name x'", 'git status']) assertSilent(call(command), command);
  for (const input of ['', 'not json', 'null', '{}', '{"tool_input":{"command":7}}']) assertSilent(run(input), input);
});

test('a find of the whole home folder or a folder above it is refused, -xdev or not, naming the project folder', () => {
  for (const command of ['find ~ -name x', 'find $HOME -xdev -name x', `find ${HOME} -xdev -name x`, 'find "${HOME}" -name x',
    `find ${HOME}/ -name x`, 'find ~/ -mount -name x', 'find /home -xdev -name x', `ls; rtk find ${HOME} -name x`, 'find ~/.. -name x',
    `find ${PROJECT} ~ -name x`]) assertDeniesHome(command);
});

test('a find inside the home folder runs as before', () => {
  for (const command of [`find ${PROJECT} -name x`, 'find . -name x', 'find ~/project -name x', 'find $HOME/project -xdev -name x',
    `find ${HOME}x -name x`, 'find /homework -name x', 'find ~user -name x', 'echo "find ~ -name x"']) assertSilent(call(command), command);
});

test('hooks.json filters the Bash handler to commands holding find and keeps the Read entry', () => {
  assert.ok(bash, 'the read guard\'s hooks.json names no Bash program');
  assert.equal(bash.if, undefined, 'Claude Code ignores "if" on the group');
  assert.deepEqual(bash.hooks, [{ type: 'command', if: 'Bash(*find *)', command: 'node', args: ['${CLAUDE_PLUGIN_ROOT}/hooks/disk-search.mjs'] }]);
  assert.deepEqual(HOOKS.find((g) => g.matcher === 'Read'),
    { matcher: 'Read', hooks: [{ type: 'command', command: 'node', args: ['${CLAUDE_PLUGIN_ROOT}/hooks/guard.mjs'] }] });
});

// DH-3015: a session that loads no plugins has the refusal from the project's own settings. They start the installed copy, which
// only a release activation changes, so this case leaves the wording to the cases above.
test('the project settings of this repository refuse a find of the whole disk without the plugin', () => {
  const file = path.join(REPO, '.claude/settings.json');
  assert.ok(fs.existsSync(file), 'this repository has no .claude/settings.json');
  const groups = JSON.parse(fs.readFileSync(file, 'utf8')).hooks.PreToolUse;
  assert.deepEqual(groups.map((g) => [g.matcher, g.hooks.length]), [['Bash', 1]]);
  const [group] = groups;
  assert.equal(group.hooks[0].if, bash.hooks[0].if, 'the condition of the plugin');
  const refused = call('find / -name x', group);
  assert.equal(refused.status, 0, refused.stderr);
  assert.notEqual(refused.stdout, '', 'no refusal for find /');
  const out = JSON.parse(refused.stdout).hookSpecificOutput;
  assert.equal(out.permissionDecision, 'deny');
  assert.ok(out.permissionDecisionReason);
  assertSilent(call(`find ${PROJECT} -name x`, group), 'a find in the project');
});
