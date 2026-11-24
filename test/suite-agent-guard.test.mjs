// DH-700: a model step of a workflow run does not run the whole suite itself; the workflow's gate runs it once.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { agentOwnRun, ancestorCommands, MAX_NAMED, REFUSAL } from './run-suite.mjs';

const agent = { CLAUDECODE: '1', ARCHON_NODE_EXECUTION: '1' };
const worktree = '/home/u/.archon/workspaces/o/r/worktrees/hb/hornbook-task-1';
const own = ['npm test', '/bin/bash -c npm test', 'claude'];

test('an agent\'s own run inside a run worktree, with no gate above it, is refused', () => {
  assert.equal(agentOwnRun({ env: agent, cwd: worktree, ancestors: own }), true);
  assert.equal(agentOwnRun({ env: agent, cwd: 'C:\\Users\\u\\.archon\\workspaces\\o\\r\\worktrees\\hb\\run', ancestors: own }), true);
});

test('a run that names its test files is not refused, and the refusal names that form (DH-364)', () => {
  assert.equal(agentOwnRun({ env: agent, cwd: worktree, ancestors: own, files: ['test/a.test.mjs'] }), false);
  assert.equal(agentOwnRun({ env: agent, cwd: worktree, ancestors: own, files: [] }), true);
  assert.ok(REFUSAL.includes('npm test -- test/<file>.test.mjs'));
});

test('an agent\'s own run that names more than 12 files is refused like the whole suite; under a gate it runs', () => {
  const names = (n) => Array.from({ length: n }, (_, i) => `test/f${i}.test.mjs`);
  assert.equal(MAX_NAMED, 12);
  assert.equal(agentOwnRun({ env: agent, cwd: worktree, ancestors: own, files: names(12) }), false);
  assert.equal(agentOwnRun({ env: agent, cwd: worktree, ancestors: own, files: names(13) }), true);
  assert.equal(agentOwnRun({ env: agent, cwd: worktree, ancestors: ['node /w/.archon/workflows/hornbook/.shared/gate.mjs check-supervisor "npm test"'], files: names(13) }), false);
  assert.equal(agentOwnRun({ env: {}, cwd: '/home/u/project', ancestors: own, files: names(13) }), false);
});

test('an agent\'s own run in a checkout of its own, outside any run worktree, is refused too (DH-902)', () => {
  const direct = ['timeout 1500 node test/run-suite.mjs', '/bin/bash -c timeout 1500 node test/run-suite.mjs', 'claude'];
  assert.equal(agentOwnRun({ env: agent, cwd: '/tmp/hb-recheck-x/wt-head', ancestors: direct }), true);
  assert.equal(agentOwnRun({ env: agent, cwd: '/tmp/hb-integrate-x/wt', ancestors: own }), true);
  assert.equal(agentOwnRun({ env: agent, cwd: '/tmp/hb-recheck-x/wt-head', ancestors: own, files: ['test/a.test.mjs'] }), false);
});

test('a wrapper a test starts inside the suite carries HB_TEST_IN_SUITE and runs, in any folder (DH-902)', () => {
  assert.equal(agentOwnRun({ env: { ...agent, HB_TEST_IN_SUITE: '1' }, cwd: '/tmp/hb-test-x/fixture', ancestors: own }), false);
  assert.equal(agentOwnRun({ env: { ...agent, HB_TEST_IN_SUITE: '1' }, cwd: worktree, ancestors: own }), false);
});

test('a gate, a host check, a missing marker, the override and unreadable ancestors all run', () => {
  assert.equal(agentOwnRun({ env: agent, cwd: worktree, ancestors: ['npm test', 'sh -c npm test', 'node /w/.archon/workflows/hornbook/.shared/gate.mjs check-supervisor "npm test"'] }), false);
  assert.equal(agentOwnRun({ env: agent, cwd: worktree, ancestors: ['npm test', 'node /h/components/backlog/lib/heavy-check-run.mjs /l/slot-1.lock'] }), false);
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
