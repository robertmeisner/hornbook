// DH-700: a model step of a workflow run does not run the whole suite itself; the workflow's gate runs it once.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { agentOwnRun, ancestorCommands } from './run-suite.mjs';

const agent = { CLAUDECODE: '1', ARCHON_NODE_EXECUTION: '1' };
const worktree = '/home/u/.archon/workspaces/o/r/worktrees/hb/harness-task-1';
const own = ['npm test', '/bin/bash -c npm test', 'claude'];

test('an agent\'s own run inside a run worktree, with no gate above it, is refused', () => {
  assert.equal(agentOwnRun({ env: agent, cwd: worktree, ancestors: own }), true);
  assert.equal(agentOwnRun({ env: agent, cwd: 'C:\\Users\\u\\.archon\\workspaces\\o\\r\\worktrees\\hb\\run', ancestors: own }), true);
});

test('a gate, a host check, another folder, a missing marker, the override and unreadable ancestors all run', () => {
  assert.equal(agentOwnRun({ env: agent, cwd: worktree, ancestors: ['npm test', 'sh -c npm test', 'node /w/.archon/workflows/harness/.shared/gate.mjs check-supervisor "npm test"'] }), false);
  assert.equal(agentOwnRun({ env: agent, cwd: worktree, ancestors: ['npm test', 'node /h/components/backlog/lib/heavy-check-run.mjs /l/slot-1.lock'] }), false);
  assert.equal(agentOwnRun({ env: agent, cwd: '/tmp/hb-integrate-x/wt', ancestors: own }), false);
  assert.equal(agentOwnRun({ env: { CLAUDECODE: '1' }, cwd: worktree, ancestors: own }), false);
  assert.equal(agentOwnRun({ env: { ARCHON_NODE_EXECUTION: '1' }, cwd: worktree, ancestors: own }), false);
  assert.equal(agentOwnRun({ env: { ...agent, HB_ALLOW_FULL_SUITE: '1' }, cwd: worktree, ancestors: own }), false);
  assert.equal(agentOwnRun({ env: agent, cwd: worktree, ancestors: null }), false);
});

test('the ancestor commands start with this process\'s parent, and an unreadable chain is null', { skip: !fs.existsSync('/proc/self/stat') }, () => {
  const list = ancestorCommands();
  assert.ok(Array.isArray(list) && list.length > 0);
  assert.equal(list[0], fs.readFileSync(`/proc/${process.ppid}/cmdline`, 'utf8').replaceAll('\0', ' ').trim());
  assert.equal(ancestorCommands(process.ppid, 0), null);
  assert.equal(ancestorCommands(2 ** 30), null);
});
