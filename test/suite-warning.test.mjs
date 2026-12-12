// DH-1349: the hb-core PreToolUse hook warns a Claude session that starts the whole test suite by hand, and never blocks it.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const HOOK = path.join(ROOT, 'components/core/hooks/suite-warning.mjs');
// A folder with no hornbook.json above it, so only the built-in whole-suite forms count.
const bare = fs.mkdtempSync(path.join(TEST_TMP, 'bare-'));

const run = (input) => spawnSync(process.execPath, [HOOK], { input, encoding: 'utf8', windowsHide: true });
const call = (command, cwd = bare) => run(JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Bash', cwd, tool_input: { command } }));

function assertWarns(res) {
  assert.equal(res.status, 0, res.stderr);
  const out = JSON.parse(res.stdout).hookSpecificOutput;
  assert.equal(out.hookEventName, 'PreToolUse');
  assert.match(out.additionalContext, /landing lane/);
  assert.match(out.additionalContext, /singleTest/);
}
function assertSilent(res) {
  assert.equal(res.status, 0, res.stderr);
  assert.equal(res.stdout, '');
}

test('a whole-suite command warns once and exits 0', () => {
  assertWarns(run('{"tool_input":{"command":"npm test"}}'));
  for (const command of ['  npm test  ', 'npm run test', 'pnpm test', 'yarn test', 'npx jest', 'npx vitest', 'npm test -- --silent']) assertWarns(call(command));
});

test('a named-file command, any other command and bad input print nothing and exit 0', () => {
  for (const command of ['npm test -- test/a.test.mjs', 'npx jest test/a.test.js', 'git status', 'npm install']) assertSilent(call(command));
  for (const input of ['', 'not json', 'null', '{"tool_input":{"command":7}}', '{}']) assertSilent(run(input));
});

test('a configured full-tier command warns only when it is the whole command', () => {
  const project = fs.mkdtempSync(path.join(TEST_TMP, 'project-'));
  fs.writeFileSync(path.join(project, 'hornbook.json'), JSON.stringify({ checkTiers: { full: { test: 'make check' }, singleTest: ['make', 'one', '{test}'] } }));
  const sub = path.join(project, 'src');
  fs.mkdirSync(sub);
  assertWarns(call('make check', project));
  assertWarns(call(' make check\n', sub));
  assert.match(JSON.parse(call('make check', project).stdout).hookSpecificOutput.additionalContext, /make one <file>/);
  assertSilent(call('make check ARGS=x', project));
  assertSilent(call('make check', bare));
});

test('a configured checks command warns too', () => {
  const project = fs.mkdtempSync(path.join(TEST_TMP, 'checks-'));
  fs.writeFileSync(path.join(project, 'hornbook.json'), JSON.stringify({ checks: { test: 'cargo test' } }));
  assertWarns(call('cargo test', project));
  assertSilent(call('cargo test one', project));
});

test('hooks.json runs the hook for Bash before each call and keeps the SessionStart entries', () => {
  const { hooks } = JSON.parse(fs.readFileSync(path.join(ROOT, 'components/core/hooks/hooks.json'), 'utf8'));
  assert.deepEqual(hooks.PreToolUse, [
    { matcher: 'Bash', hooks: [{ type: 'command', command: 'node', args: ['${CLAUDE_PLUGIN_ROOT}/hooks/suite-warning.mjs'] }] },
  ]);
  assert.deepEqual(hooks.SessionStart, [
    { hooks: [{ type: 'command', command: 'node', args: ['${CLAUDE_PLUGIN_ROOT}/hooks/session-start.mjs'] }] },
    { matcher: 'compact|clear', hooks: [{ type: 'command', command: 'node', args: ['${CLAUDE_PLUGIN_ROOT}/hooks/session-start.mjs', '--forget'] }] },
  ]);
});

// DH-1987: a find from the root folder without -xdev or -mount crosses into mounted drives (/mnt/c under WSL) and can hold a step
// open long after its answer, so the hook refuses it and names both ways out.
function assertDenies(res) {
  assert.equal(res.status, 0, res.stderr);
  assert.notEqual(res.stdout, '', 'the hook printed no refusal');
  const out = JSON.parse(res.stdout).hookSpecificOutput;
  assert.equal(out.hookEventName, 'PreToolUse');
  assert.equal(out.permissionDecision, 'deny');
  assert.match(out.permissionDecisionReason, /-xdev/);
  assert.match(out.permissionDecisionReason, /folder/);
}

test('a find of the whole disk is refused with a reason naming -xdev and a folder', () => {
  for (const command of ['find / -name x', 'ls; find / -name x', 'rtk find / -name x', 'hb-rtk find / -name x', 'ls && find / -name x | head -3',
    'find / -path /proc -prune -o -type d -name "archon*" -print 2>/dev/null | head -3', 'find -L / -name x', 'find "/" -name x']) assertDenies(call(command));
});

test('any other find, and find / only mentioned in quotes, is not refused', () => {
  for (const command of ['find . -name x', 'find /etc -name x', 'find / -xdev -name x', 'find / -mount -name x', 'echo "find / -name x"', "echo 'ls; find / -name x'"]) assertSilent(call(command));
});
