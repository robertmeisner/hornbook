// DH-2224: a linked worktree whose own manifest names a private workflowRemote the primary checkout does not use
// refuses every Hornbook-ref write, naming both manifests and the fix; doctor shows the refusal (issue 257).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { git, ledgerTip, makeProject, run, task, writeJsonFile } from './backlog-helpers.mjs';
import { readLedgerHistory } from '../components/backlog/lib/flow-history.mjs';
import { doctor, doctorProbe, printDoctor } from '../src/doctor.mjs';

const COORD = { as: 'claude:coord' };
const manifest = (workflowRemote) => ({ name: 'routing-fixture', version: '1.0.0', checks: 'none', ...(workflowRemote && { workflowRemote }) });
const hbRefs = (repo) => git(repo, 'for-each-ref', '--format=%(refname)', 'refs/heads/hb/');

// A clone with origin and a private bare remote added under `alias`.
function withRemote(root, project, alias, name) {
  const repo = path.join(root, name);
  git(root, 'init', '-q', '--bare', '-b', 'main', repo);
  git(repo, 'config', 'receive.autoGc', 'false');
  git(project, 'remote', 'add', alias, repo);
  git(project, 'push', '-q', alias, 'main');
  return repo;
}

// Issue 257: the primary checkout is on main without workflowRemote; the worktree is on a branch that commits hb-private.
function staleFixture() {
  const { root, project, remote: publicRepo } = makeProject();
  const privateRepo = withRemote(root, project, 'hb-private', 'private.git');
  git(project, 'switch', '-q', '-c', 'private-main');
  writeJsonFile(project, 'hornbook.json', manifest('hb-private'));
  git(project, 'add', 'hornbook.json');
  git(project, 'commit', '-qm', 'route Hornbook refs to hb-private');
  git(project, 'push', '-q', 'hb-private', 'private-main');
  git(project, 'switch', '-q', 'main');
  const worktree = path.join(root, 'wt');
  git(project, 'worktree', 'add', '-q', worktree, 'private-main');
  return { root, project, worktree, publicRepo, privateRepo };
}

const refusal = (stderr, project, worktree) => {
  assert.match(stderr, /workflowRemote routing refused/);
  assert.ok(stderr.includes(path.join(fs.realpathSync(worktree), 'hornbook.json')), stderr);
  assert.ok(stderr.includes(path.join(fs.realpathSync(project), 'hornbook.json')), stderr);
  assert.match(stderr, /hb sync/);
};

test('init in a worktree whose manifest names a private route the primary lacks is refused and writes no ref', () => {
  const { project, worktree, publicRepo, privateRepo } = staleFixture();
  const result = run(worktree, ['init', '--prefix', 'DH'], COORD);
  assert.equal(result.status, 1, result.stdout);
  refusal(result.stderr, project, worktree);
  assert.match(result.stderr, /sets workflowRemote hb-private.*sets none, so the route is origin/s);
  assert.equal(hbRefs(publicRepo), '');
  assert.equal(hbRefs(privateRepo), '');
});

test('a worktree naming another private alias than the primary is refused on new, while reads use the primary route', () => {
  const { root, project, remote: publicRepo } = makeProject();
  const privateRepo = withRemote(root, project, 'hb-private', 'private.git');
  const otherRepo = withRemote(root, project, 'hb-other', 'other.git');
  writeJsonFile(project, 'hornbook.json', manifest('hb-private'));
  const { ledger } = task(project, ['init', '--prefix', 'DH', '--json'], COORD);
  const worktree = path.join(root, 'wt-other');
  git(project, 'worktree', 'add', '-q', '--detach', worktree, 'HEAD');
  writeJsonFile(worktree, 'hornbook.json', manifest('hb-other'));

  const result = run(worktree, ['new', 'Refused task', '--json'], COORD);
  assert.equal(result.status, 1, result.stdout);
  refusal(result.stderr, project, worktree);
  assert.match(result.stderr, /sets workflowRemote hb-other.*sets hb-private/s);
  assert.equal(ledgerTip(privateRepo), ledger);
  assert.equal(hbRefs(privateRepo), 'refs/heads/hb/backlog');
  assert.equal(hbRefs(publicRepo), '');
  assert.equal(hbRefs(otherRepo), '');
  // Reads go on, on the primary's route.
  assert.equal(task(worktree, ['list', '--json']).ledger, ledger);
  assert.equal(readLedgerHistory(worktree).coverage.status !== 'invalid', true);
});

test('doctor reports the disagreement on its remotes and backlog lines instead of an origin route', () => {
  const { root, worktree } = staleFixture();
  const home = path.join(root, 'home');
  fs.mkdirSync(home);
  const env = { ...process.env, HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: path.join(home, 'xdg'), HB_HOME: path.join(home, 'hb') };
  const external = { spend: () => ({ usd: 0, tokens: 0, runs: 0, dayUsd: 0, dayTokens: 0 }), projects: () => [] };
  const report = doctor(worktree, { env, external, probe: { ...doctorProbe(worktree, env), cli: () => ({ state: 'absent' }) } });
  assert.match(report.remotes.unavailable, /^workflowRemote routing refused: .*hb sync/s);
  const lines = [];
  const log = console.log;
  console.log = (s) => lines.push(String(s));
  try { printDoctor(report); } finally { console.log = log; }
  assert.ok(lines.some((line) => line.startsWith('remotes unavailable: workflowRemote routing refused')), lines.join('\n'));
  assert.ok(!lines.some((line) => line.startsWith('remotes origin:')), lines.join('\n'));
});

test('worktrees that agree with the primary, or name no private route, keep writing as before', () => {
  const { root, project, remote: publicRepo } = makeProject();
  const privateRepo = withRemote(root, project, 'hb-private', 'private.git');
  writeJsonFile(project, 'hornbook.json', manifest('hb-private'));
  const { ledger } = task(project, ['init', '--prefix', 'DH', '--json'], COORD);
  const unset = path.join(root, 'wt-unset');
  git(project, 'worktree', 'add', '-q', '--detach', unset, 'HEAD');
  const agreeing = path.join(root, 'wt-agree');
  git(project, 'worktree', 'add', '-q', '--detach', agreeing, 'HEAD');
  writeJsonFile(agreeing, 'hornbook.json', manifest('hb-private'));
  task(unset, ['new', 'From a worktree without a route', '--json'], COORD);
  const afterUnset = ledgerTip(privateRepo);
  assert.notEqual(afterUnset, ledger);
  task(agreeing, ['new', 'From an agreeing worktree', '--json'], COORD);
  assert.notEqual(ledgerTip(privateRepo), afterUnset);
  assert.equal(hbRefs(publicRepo), '');

  // Neither the primary nor the worktree names a route: origin, as before.
  const plain = makeProject();
  const plainTree = path.join(plain.root, 'wt-plain');
  git(plain.project, 'worktree', 'add', '-q', '--detach', plainTree, 'HEAD');
  task(plainTree, ['init', '--prefix', 'DH', '--json'], COORD);
  const before = ledgerTip(plain.remote);
  task(plainTree, ['new', 'From a plain worktree', '--json'], COORD);
  assert.notEqual(ledgerTip(plain.remote), before);
});
