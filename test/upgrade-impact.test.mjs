import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { buildRelease, builderIdentity, lockProject } from '../src/build.mjs';
import { activate, install, readActive, releasePath } from '../src/project.mjs';
import { sha256, treeHash, walk, writeJson } from '../src/util.mjs';
import { commitOnTaskBranch, fixtures, git, task, tmp, writeJsonFile } from './backlog-helpers.mjs';
import { privateRoute } from './private-route-fixture.mjs';

const root = path.resolve(import.meta.dirname, '..');
const shipped = path.join(root, 'components/backlog');
const marker = 'PRIVATE_MARK';
const local = (kind, dir) => ({ kind, source: { type: 'local', path: dir } });
function manifest(p, version, reader = shipped) {
  writeJson(path.join(p, 'harness.json'), {
    name: 'fixture', version, agents: ['claude', 'codex'], archon: { provider: 'codex', model: 'm', effort: 'low', workflowSkills: [] },
    checks: { ok: 'node -e 0' }, components: {
      core: local('plugin', path.join(root, 'components/core')), policy: local('policy', path.join(root, 'components/policy')), backlog: local('backlog', reader),
    },
  });
}

function commitSetup(p) {
  git(p, 'add', '-f', 'harness.json', '.harness/active.json', '.harness/ledger.json');
  git(p, 'commit', '-qm', 'activation');
  git(p, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
}

// The earlier rule held unadjudicated should findings open as well as blockers.
async function reviewed() {
  const f = fixtures.claimed(), p = f.project;
  const { batchBaseline: base, claim } = task(p, ['status', 'DH-1', '--json']);
  const head = commitOnTaskBranch(p, 'DH-1');
  const findings = ['should', 'should', 'should', 'nit'].map((severity, i) => ({ id: 'F' + (i + 1), severity, text: marker }));
  task(p, ['record', 'DH-1', 'review', '--file', writeJsonFile(tmp(), 'review.json', { base, head, findings })], { as: 'claude:reviewer' });
  const receipt = task(p, ['history', '--task', 'DH-1', '--json']).history.find(r => r.type === 'review').receipt;
  git(p, 'checkout', '-q', 'main');
  const reader = path.join(p, 'reader');
  fs.renameSync(path.join(p, '.harness/bin'), reader);
  const state = path.join(reader, 'lib/state.mjs');
  fs.writeFileSync(state, fs.readFileSync(state, 'utf8').replace('f.severity === severity).map', "(f.severity === severity || f.severity === 'should')).map"));
  manifest(p, '1.0.0', reader);
  const built = await buildRelease(p);
  install(p, built.dir);
  manifest(p, '1.0.1');
  await lockProject(p);
  commitSetup(p);
  return { ...f, receipt, head, claim, reader };
}

const stamp = dir => treeHash(dir, walk(dir, new Set()), file => fs.statSync(file).mtimeMs + ':' + sha256(fs.readFileSync(file)));
function cli(p, args, expected = 0, project = p) {
  const home = tmp(), scratch = tmp(), trace = path.join(tmp(), 'trace.cjs');
  fs.writeFileSync(trace, `
    const fs = require('node:fs'), cp = require('node:child_process');
    const refuse = () => { console.trace('UNSAFE_ATTEMPT'); process.exit(91); };
    require('node:net').Socket.prototype.connect = refuse;
    for (const method of ['writeFileSync','appendFileSync','mkdirSync','renameSync','unlinkSync','rmSync','chmodSync','copyFileSync']) {
      const original = fs[method];
      fs[method] = (...a) => {
        if ([process.cwd(), process.env.HOME].some(dir => (method === 'copyFileSync' ? [a[1]] : a.slice(0, 2)).some(file => String(file).startsWith(dir)))) refuse();
        return original(...a);
      };
    }
    const start = cp.spawnSync;
    cp.spawnSync = (command, args, opts) => {
      const env = opts.env || process.env;
      if (command !== 'git' || ['fetch','push','clone'].includes(args[0]) || env.GIT_ALLOW_PROTOCOL !== '' || env.GIT_OPTIONAL_LOCKS !== '0') refuse();
      return start(command, args, opts);
    };
    require('node:module').syncBuiltinESMExports();
  `);
  const env = { ...process.env, HB_HOME: home, HOME: home, USERPROFILE: home, TMPDIR: scratch, TMP: scratch, TEMP: scratch,
    GIT_TRACE: path.join(home, 'trace'), GIT_TRACE2_EVENT: path.join(home, 'events'), NODE_DISABLE_COMPILE_CACHE: '1' };
  const snapshot = () => [stamp(p), stamp(home), fs.readdirSync(scratch)];
  const before = snapshot();
  const r = spawnSync(process.execPath, ['--import', pathToFileURL(trace).href, path.join(root, 'bin/hb.mjs'), 'upgrade', ...args, '--project', project],
    { cwd: p, encoding: 'utf8', env, windowsHide: true });
  assert.deepEqual(snapshot(), before, r.stderr);
  assert.doesNotMatch(r.stdout + r.stderr, /PRIVATE_MARK|UNSAFE_ATTEMPT|https?:\/\//);
  assert.ok(!(r.stdout + r.stderr).includes(p));
  assert.equal(r.status, expected, r.stderr + r.stdout);
  return r.stdout;
}

test('claimed review and binding on a pinned preview without an installed candidate', async () => {
  const { project: p, head, claim, receipt, reader } = await reviewed();
  git(p, 'remote', 'set-url', 'origin', path.join(p, marker));
  const args = ['--preview', '--json'];
  const json = cli(p, args);
  assert.equal(cli(p, args), json);
  const result = JSON.parse(json);
  const active = readActive(p);
  assert.equal(result.status, 'changes');
  assert.equal(result.ledger, git(p, 'rev-parse', 'origin/hb/backlog'));
  assert.equal(result.route, 'origin');
  const pairs = git(p, 'for-each-ref', '--format=%(refname) %(objectname)', 'refs/heads', 'refs/remotes/origin').split('\n').map(l => l.split(' '));
  assert.equal(result.refsDigest, sha256(JSON.stringify(pairs)));
  assert.equal(result.active.id, active.release);
  assert.equal(result.active.revision, active.builder.revision ?? null);
  assert.equal(result.active.readerHash, treeHash(reader));
  assert.equal(result.candidate.kind, 'prospective');
  assert.equal(result.candidate.revision, builderIdentity().revision ?? null);
  assert.equal(result.candidate.readerHash, treeHash(shipped));
  assert.equal(result.changes.length, 1);
  const [change] = result.changes;
  assert.deepEqual([change.id, change.before.stage, change.after.stage, change.direction, change.advancesWhileClaimed], ['DH-1', 'REVIEW', 'VERIFY', 'advance', true]);
  assert.deepEqual(change.before.claim, { holder: claim.actor.id, receipt: claim.receipt });
  assert.deepEqual(change.after.claim, change.before.claim);
  assert.equal(change.after.taskTip, head);
  const findings = [1, 2, 3].map(n => ({ ref: receipt + '#F' + n, change: 'moved to advice' }));
  assert.deepEqual(change.findings, findings);
  const text = cli(p, ['--preview']);
  assert.match(text, /DH-1 REVIEW -> VERIFY .*advances while claimed/);
  assert.equal(text.split(claim.receipt).length, 3);
  for (const f of findings) assert.ok(text.includes(f.ref + ' ' + f.change));
  assert.doesNotMatch(text, /#F4/);
});
