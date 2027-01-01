// A plain project set up on a private workflow route (DH-1076), shared by the tests that drive it through the CLI: its
// public origin keeps code only and refuses (and logs) every receive-pack; the private bare remote named by
// workflowRemote holds the integration branch, the ledger and the task branches. Not a *.test.mjs file: npm test skips it.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { TEST_TMP } from './temp-root.mjs';
import { git, makeReady, refine, task } from './backlog-helpers.mjs';
import { standInBytes } from './stand-in-binary.mjs';
import { gateWorkflow, legacyWorkflow, PLATFORM } from './release-fixture.mjs';
import { sha256 } from '../src/util.mjs';
import { statePath } from '../src/names.mjs';

export const ROOT = path.resolve(import.meta.dirname, '..');
export const HB = path.join(ROOT, 'bin/hb.mjs');
export const REMOTE = 'hb-private';
export const COORD = 'claude:coord';
// The stand-in Archon is this node binary (a launcher under Bun, DH-1911); its digest is the same for every case, and hashing the 126 MB file once per
// file instead of once per manifest costs less without changing what the lock records.
const NODE_SHA = sha256(standInBytes());

export const hb = (s, args, env = {}) => spawnSync(process.execPath, [HB, ...args, '--project', s.project],
  { cwd: s.project, encoding: 'utf8', env: { ...process.env, GIT_TRACE: s.trace, ...env }, windowsHide: true });
export const ok = (r) => { assert.equal(r.status, 0, `${r.stderr}\n${r.stdout}`); return r; };
export const refused = (r, why) => { assert.equal(r.status, 1, `${r.stderr}\n${r.stdout}`); assert.match(r.stderr, why); };

// Every receive-pack the public endpoint was asked for, from Git's own trace of the commands it started.
export const publicPushes = (s) => (fs.existsSync(s.trace) ? fs.readFileSync(s.trace, 'utf8') : '').split('\n')
  .filter((line) => /receive-pack/.test(line) && line.includes(s.publicRepo));
export const publicRefs = (s) => git(s.publicRepo, 'for-each-ref', '--format=%(refname) %(objectname)');

// A plain project at a code tip: its public origin denies and logs every push, its private bare remote is empty.
export function plainProject() {
  const root = fs.mkdtempSync(path.join(TEST_TMP, 'private-project-'));
  const publicRepo = path.join(root, 'public.git');
  const privateRepo = path.join(root, 'private.git');
  for (const repo of [publicRepo, privateRepo]) {
    git(root, 'init', '-q', '--bare', '-b', 'main', repo);
    git(repo, 'config', 'receive.autoGc', 'false');
  }
  const log = path.join(root, 'public-receive.log');
  fs.writeFileSync(path.join(publicRepo, 'hooks/pre-receive'), `#!/bin/sh\ncat >> "${log}"\nexit 1\n`, { mode: 0o755 });
  const project = path.join(root, 'p');
  git(root, 'clone', '-q', publicRepo, project);
  for (const [key, value] of [['user.name', 'tester'], ['user.email', 'tester@example.com'], ['maintenance.auto', 'false']]) git(project, 'config', key, value);
  fs.writeFileSync(path.join(project, 'app.txt'), 'v1\n');
  fs.writeFileSync(path.join(project, 'check.cjs'), "process.exit(require('fs').existsSync('docs/change.md') ? 0 : 3);\n");
  // A small workflows component of the project's own: the two workflows hb deliver runs, with the gates the stand-in Archon reports.
  for (const [name, text] of [['hornbook-task', legacyWorkflow(['provenance', 'verify', 'final-gate'])], ['hornbook-integrate', gateWorkflow(['provenance', 'candidate', 'final-gate'], { name: 'hornbook-integrate' })]]) {
    fs.mkdirSync(path.join(project, 'flows', name), { recursive: true });
    fs.writeFileSync(path.join(project, 'flows', name, `${name}.yaml`), text);
  }
  git(project, 'add', '-A');
  git(project, 'commit', '-qm', 'app');
  // The code tip is published before Hornbook exists: the fixture's own push, with the hook not yet denying.
  fs.renameSync(path.join(publicRepo, 'hooks/pre-receive'), path.join(publicRepo, 'hooks/pre-receive.off'));
  git(project, 'push', '-q', 'origin', 'main');
  fs.renameSync(path.join(publicRepo, 'hooks/pre-receive.off'), path.join(publicRepo, 'hooks/pre-receive'));
  return { root, project, publicRepo, privateRepo, log, trace: path.join(root, 'git.trace') };
}

// The manifest the operator writes after hb init: local components, the fixture's check and the private route.
export function configure(s) {
  const file = path.join(s.project, 'hornbook.json');
  const init = JSON.parse(fs.readFileSync(file, 'utf8'));
  const bin = path.basename(process.execPath);
  const manifest = {
    name: 'shop', version: '1.0.0', agents: ['claude'], checks: { test: 'node check.cjs' }, limits: init.limits, integration: init.integration,
    archon: { provider: 'claude', model: 'test', effort: 'low' },
    components: {
      archon: { kind: 'tool', source: { type: 'github-release', repo: 'test/archon', constraint: 'test' }, assets: { [PLATFORM]: bin }, bin: { [PLATFORM]: bin } },
      policy: { kind: 'policy', source: { type: 'local', path: path.join(ROOT, 'components/policy') } },
      backlog: { kind: 'backlog', source: { type: 'local', path: path.join(ROOT, 'components/backlog') } },
      workflows: { kind: 'workflows', source: { type: 'local', path: 'flows' } },
    },
    workflowRemote: REMOTE,
  };
  fs.writeFileSync(file, `${JSON.stringify(manifest, null, 2)}\n`);
  const archon = { kind: 'tool', source: manifest.components.archon.source, version: 'test', tag: 'test', commit: 'a'.repeat(40), assets: { [PLATFORM]: { name: bin, sha256: NODE_SHA } } };
  fs.writeFileSync(path.join(s.project, 'hornbook.lock.json'), `${JSON.stringify({ components: { archon } }, null, 2)}\n`);
  git(s.project, 'remote', 'add', REMOTE, s.privateRepo);
}

// The commands hb apply or hb upgrade printed under "Setup files to save", run in the project, then one commit.
export function commitSetup(s, out, message) {
  for (const line of out.split('\n').filter((l) => /^ {2}git (add|rm) /.test(l))) {
    const r = spawnSync('sh', ['-c', line.trim()], { cwd: s.project, encoding: 'utf8', windowsHide: true });
    assert.equal(r.status, 0, r.stderr);
  }
  git(s.project, 'commit', '-qm', message);
}

export function saveSetup(s, out, message) {
  commitSetup(s, out, message);
  git(s.project, 'push', '-q', REMOTE, 'main');
}

// DH-3065: from hb apply until the first push the four commands name the one missing step, with the project's own remote
// (`alias`) and branch, and after the push neither. `s` is a project where hb apply has just run; `commit` saves the setup.
export function assertSetupSteps(s, alias, commit) {
  const id = 'SHOP-1';
  ok(hb(s, ['task', 'new', 'First task', '--as', COORD]));
  refine(s.project, id, COORD);
  task(s.project, ['save', id], { as: COORD });
  makeReady(s.project, id);
  const commands = [['start', '--as', COORD], ['doctor'], ['run', 'hornbook-task', '--task', id, '--as', COORD], ['deliver', id, '--as', COORD]];
  const said = (args) => {
    const r = hb(s, args);
    const text = `${r.stdout}\n${r.stderr}`;
    // hb deliver's document repeats the words inside JSON; the plain lines are the ones a person reads.
    return { r, text, lines: text.split('\n').filter((l) => /setup is (not committed|committed)/.test(l) && !/^\s*"/.test(l)) };
  };
  const stopped = (args, reason, next) => {
    const r = hb(s, args);
    assert.equal(r.status, 1, r.stderr);
    const result = JSON.parse(r.stdout);
    assert.equal(result.outcome, 'blocked');
    const said = r.stderr.trimEnd().split(/\r?\n/), last = said.slice(-2);
    assert.match(last[0], /^hb: blocked: /);
    assert.match(said.join('\n'), reason);
    assert.match(last[1], next);
  };
  const every = (state, command, other, next) => {
    for (const args of commands) {
      const { r, text, lines } = said(args);
      assert.ok(lines.length, `hb ${args[0]} names no missing step: ${text}`);
      for (const line of lines) {
        const step = line.slice(line.search(/the Hornbook setup is/i));
        assert.match(step, state, `hb ${args[0]}: ${line}`);
        assert.ok(step.includes(`${alias}/main`), `hb ${args[0]} names ${alias}/main: ${line}`);
        assert.ok(step.split(/\s+/).length <= 40, `hb ${args[0]}: ${step.split(/\s+/).length} words: ${step}`);
      }
      assert.ok(text.includes(command), `hb ${args[0]} names ${command}: ${text}`);
      assert.ok(!text.includes(other), `hb ${args[0]} names ${other}: ${text}`);
      if (alias !== 'origin') assert.doesNotMatch(text, /git push origin/);
      if (['run', 'deliver'].includes(args[0])) assert.equal(r.status, 1, text);
    }
    // A delivery that stops here ends as every other one: one document on stdout, then the outcome and the next step.
    for (const args of [commands[3], ['deliver', '--batch', id, 'SHOP-2', '--as', COORD]]) stopped(args, state, next);
    assert.equal(JSON.parse(ok(hb(s, ['task', 'status', id, '--json'])).stdout).stage, 'READY', 'the task stays unclaimed');
    assert.equal(fs.existsSync(statePath(s.project, 'runs.jsonl')), false, 'no run is recorded');
  };
  // A release whose files were changed keeps its own message: the missing commit is not what stops it.
  const active = JSON.parse(fs.readFileSync(statePath(s.project, 'active.json'), 'utf8')).release;
  const file = path.join(statePath(s.project, 'releases'), active, 'archon/hornbook/.shared/limits.json');
  const bytes = fs.readFileSync(file);
  fs.appendFileSync(file, '\n');
  assert.deepEqual(said(commands[2]).lines, []);
  fs.writeFileSync(file, bytes);

  // hb apply stages nothing itself, so before the staging the step names the commands it lists.
  every(/is not committed yet.*run hb apply and the git add commands it lists, then git commit/i, 'git commit -m "Set up Hornbook"', 'git push',
    /^next: run hb apply and the git add commands it lists$/);
  // A plain git add leaves out the release folder, which the state folder's own .gitignore hides: the commit alone would
  // save half a setup, so the step still names the commands, and the report keeps both warnings about the files.
  git(s.project, 'add', '.');
  assert.match(said(['doctor']).lines.join('\n'), /run hb apply and the git add commands it lists, then git commit/);
  const { warnings } = JSON.parse(hb(s, ['doctor', '--json']).stdout);
  for (const missing of [/^the committed tree \(HEAD\) lacks /, /^Git holds active\.json but not the active release folder/]) assert.equal(warnings.filter((w) => missing.test(w)).length, 1, warnings.join('\n'));
  assert.ok(hb(s, ['doctor']).stdout.trimEnd().split('\n').every((l) => l.length < 1000), 'the short screen lists no hundred paths');
  commit();
  every(/is committed but not pushed/i, `git push ${alias} main`, 'git commit', new RegExp(`^next: (for ${id}, )?run git push ${alias} main$`));
  // A task with an integration branch of its own is cut from that one, which has the setup.
  git(s.project, 'push', '-q', alias, 'main:release');
  ok(hb(s, ['task', 'new', 'Second task', '--as', COORD]));
  refine(s.project, 'SHOP-2', COORD, { integration: 'release', baseline: 'release' });
  task(s.project, ['save', 'SHOP-2'], { as: COORD });
  makeReady(s.project, 'SHOP-2');
  for (const args of [['run', 'hornbook-task', '--task', 'SHOP-2', '--preflight', '--as', COORD], ['deliver', 'SHOP-2', '--as', COORD]]) assert.deepEqual(said(args).lines, [], `hb ${args[0]} of a task on another branch`);
  git(s.project, 'push', '-q', alias, 'main');
  for (const args of [...commands.slice(0, 2), [...commands[2], '--preflight']]) assert.deepEqual(said(args).lines, [], `hb ${args[0]} after the push`);
  stopped(['deliver', 'SHOP-99', '--as', COORD], /no task SHOP-99/, new RegExp(`^next: .*hb deliver SHOP-99 --as ${COORD}`));
}
