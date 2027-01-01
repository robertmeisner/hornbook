// DH-919: a branch the project declares protected (integration.protected in the manifest at origin's tip of the task's
// integration branch) is refused before any paid step, and the refusal names the pull-request route. Everything here
// runs offline against local bare remotes and starts no Archon process or hosting program.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { preflightReport } from '../src/run-preflight-report.mjs';
import { preflightRun } from '../src/run-preflight.mjs';
import { journals, launchIntegrate, protectedTarget } from '../src/integrate.mjs';
import { writeFile, writeJson } from '../src/util.mjs';
import { fixtures, git } from './backlog-helpers.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { saveSetup, sealRelease } from './release-fixture.mjs';

const COORD = 'claude:coord', CLAIMANT = 'codex:w1';
// What the person must be told: the branch, the key, the correction of the task's integration and the route.
const names = (id, branch) => [branch, 'integration.protected', `hb task scope-change ${id} --reason <reason> --regrill`, `hb promote <task>... --to ${branch}`];
const hasAll = (text, parts) => parts.forEach((part) => assert.ok(text.includes(part), `${part} missing from: ${text}`));
const caught = (fn) => { try { fn(); } catch (e) { return e; } return null; };
const manifest = (list) => JSON.stringify({ integration: { protected: list } });

// A claimed task DH-1 whose integration is main. Building it is the slow part, so the tests of the preflight share one
// project; each test publishes the manifest it needs before it reads anything, and nothing else changes between them.
let shared;
function claimedProject() {
  if (shared) return shared;
  const { project, root } = fixtures.claimed();
  // `commit` makes the manifest a commit on the local main; `publish` also pushes it, so origin's main holds it.
  const commit = (text) => {
    fs.writeFileSync(path.join(project, 'harness.json'), text);
    git(project, 'add', 'harness.json');
    git(project, 'commit', '-qm', 'manifest');
    return git(project, 'rev-parse', 'HEAD');
  };
  const publish = (text) => { commit(text); git(project, 'push', '-q', 'origin', 'main'); };
  const groom = () => preflightRun(project, 'hornbook-groom', '', { task: 'DH-1', actor: COORD, claimed: true });
  const build = () => preflightRun(project, 'hornbook-task', '', { task: 'DH-1', actor: CLAIMANT, noWorktree: true });
  // Just enough of a release and two one-node workflows for `hb run --preflight` to read; no model step is involved.
  writeJson(path.join(project, '.harness/releases/rel/release.json'), { id: 'rel', agents: [], skills: {}, components: {}, tools: {} });
  sealRelease(path.join(project, '.harness/releases/rel'));
  writeJson(path.join(project, '.harness/active.json'), { release: 'rel' });
  saveSetup(project);
  for (const wf of ['hornbook-groom', 'hornbook-task']) writeFile(path.join(project, `.archon/workflows/hornbook/${wf}/${wf}.yaml`), `name: ${wf}\nnodes:\n  - id: gather\n    bash: echo hi\n`);
  const env = { ...process.env, HB_HOME: path.join(root, 'home') };
  const report = (workflow) => preflightReport(project, workflow, { task: 'DH-1', actor: workflow === 'hornbook-groom' ? COORD : CLAIMANT, claimed: workflow === 'hornbook-groom', noWorktree: workflow === 'hornbook-task', env });
  shared = { project, commit, publish, groom, build, report };
  return shared;
}

test('a protected integration branch refuses the groom and the build by name before any Archon process', () => {
  const p = claimedProject();
  for (const list of [['main'], ['refs/heads/main']]) {
    p.publish(manifest(list));
    for (const run of [p.groom, p.build]) {
      const e = caught(run);
      assert.equal(e?.refusal, 'protected-target', JSON.stringify(list));
      hasAll(e.message, names('DH-1', 'main'));
    }
  }
});

test('--preflight prints the refusal as one unmet line for the groom and the build', () => {
  const p = claimedProject();
  p.publish(JSON.stringify({ integration: { allow: [] } }));
  for (const workflow of ['hornbook-groom', 'hornbook-task']) assert.deepEqual(p.report(workflow).lines.filter((l) => l.startsWith('unmet:')), [], `${workflow} with no declaration`);
  p.publish(manifest(['main']));
  for (const workflow of ['hornbook-groom', 'hornbook-task']) {
    const report = p.report(workflow);
    const unmet = report.lines.filter((l) => l.startsWith('unmet:'));
    assert.equal(report.ok, false, workflow);
    assert.equal(unmet.length, 1, workflow);
    hasAll(unmet[0], names('DH-1', 'main'));
  }
});

test('no key, an empty list, other branches or an unreadable manifest leave both runs as they were', () => {
  const p = claimedProject();
  p.publish(JSON.stringify({ integration: { allow: [] } }));
  const before = { groom: p.groom(), build: p.build() };
  for (const [why, text] of [['an empty list', manifest([])], ['other branches', manifest(['staging', 'refs/heads/develop'])], ['a manifest that is not JSON', '{ not json']]) {
    p.publish(text);
    assert.deepEqual({ groom: p.groom(), build: p.build() }, before, why);
  }
});

test('a declaration that is not a list is refused by both runs with the same code, naming the key', () => {
  const p = claimedProject();
  p.publish(manifest('main'));
  for (const run of [p.groom, p.build]) {
    const e = caught(run);
    assert.equal(e?.refusal, 'protected-target');
    assert.ok(e.message.includes('integration.protected'), e.message);
  }
});

test('the reader takes only a list of exact branch names and matches a branch with or without refs/heads/', () => {
  const p = claimedProject();
  const read = (text, branch = 'main') => protectedTarget(p.project, p.commit(text), branch, 'DH-1');
  for (const [list, branch] of [[['main']], [['refs/heads/main']], [['staging', 'main']], [['main'], 'refs/heads/main']]) assert.equal(read(manifest(list), branch ?? 'main').ok, false, JSON.stringify(list));
  for (const list of [undefined, [], ['staging'], ['mainline'], ['refs/heads/staging']]) assert.deepEqual(read(manifest(list)), { ok: true }, JSON.stringify(list));
  for (const bad of ['main', null, true, { main: true }, [1], [''], [null], ['feat/*'], ['release/[12]'], ['a?'], ['main', ['main']]]) {
    const r = read(manifest(bad));
    assert.equal(r.ok, false, JSON.stringify(bad));
    assert.ok(r.reason.includes('integration.protected') && r.reason.includes('malformed'), r.reason);
  }
  // Nothing readable is no refusal: not JSON, no manifest at that commit, a commit that does not exist.
  assert.deepEqual(read('{ not json'), { ok: true });
  assert.deepEqual(protectedTarget(p.project, git(p.project, 'rev-list', '--max-parents=0', 'HEAD'), 'main', 'DH-1'), { ok: true });
  assert.deepEqual(protectedTarget(p.project, 'refs/remotes/origin/no-such-branch', 'main', 'DH-1'), { ok: true });
});

// A project with a stub task script that answers `show`, as test/integrate-launch.test.mjs builds it. `declare` commits
// the manifest to origin's main.
function launchProject() {
  const root = fs.mkdtempSync(path.join(TEST_TMP, 'hb-protected-'));
  const remote = path.join(root, 'remote.git');
  const run = (cwd, ...a) => execFileSync('git', a, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }).trim();
  run(root, 'init', '-q', '--bare', '-b', 'main', remote);
  const dir = path.join(root, 'p');
  run(root, 'clone', '-q', remote, dir);
  for (const [k, v] of [['user.name', 't'], ['user.email', 't@example.com'], ['commit.gpgsign', 'false']]) run(dir, 'config', k, v);
  const declare = (integration) => {
    fs.writeFileSync(path.join(dir, 'harness.json'), JSON.stringify({ integration }));
    run(dir, 'add', '-A');
    run(dir, 'commit', '-qm', 'manifest');
    run(dir, 'push', '-q', 'origin', 'main');
    return run(dir, 'rev-parse', 'HEAD');
  };
  const target = declare(allow);
  fs.mkdirSync(path.join(dir, '.harness/bin'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.harness/active.json'), JSON.stringify({ release: 'rel' }));
  fs.mkdirSync(path.join(dir, '.harness/releases/rel/archon/hornbook/.shared'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.harness/releases/rel/archon/hornbook/.shared/checks.json'), JSON.stringify({ test: 'node --version' }));
  sealRelease(path.join(dir, '.harness/releases/rel'));
  const head = 'b'.repeat(40);
  const show = { ledger: 'c'.repeat(40), id: 'DH-9', version: 'v1', meta: { coordinator: COORD, po: 'human:robert', integration: 'main' },
    derived: { stage: 'VERIFY', claim: { baseline: target }, released: null, batchBaseline: target, reviewedHead: head, inputs: { taskBranch: head } } };
  fs.writeFileSync(path.join(dir, '.harness/stub.json'), JSON.stringify({ show }));
  fs.writeFileSync(path.join(dir, '.harness/bin/task.mjs'), `import fs from 'node:fs';
process.stdout.write(JSON.stringify(JSON.parse(fs.readFileSync(new URL('../stub.json', import.meta.url), 'utf8'))[process.argv[2]]));
`);
  return { dir, declare, bases: () => run(dir, 'branch', '--list', 'hb/integrate-base/*') };
}
const allow = { allow: [{ target: 'main', actors: [COORD] }] };
const launch = (p, opts = {}) => launchIntegrate(p.dir, { task: 'DH-9', actor: COORD, listRuns: () => ({ runs: [] }), ...opts });

test('a launch for a listed integration branch is refused as protected-target, with or without --preflight, and writes no journal', () => {
  const p = launchProject();
  p.declare({ ...allow, protected: ['main'] });
  for (const preflight of [false, true]) {
    const e = caught(() => launch(p, { preflight }));
    assert.equal(e?.code, 'protected-target', `preflight ${preflight}`);
    hasAll(e.message, names('DH-9', 'main'));
    assert.deepEqual(journals(p.dir), []);
    assert.equal(p.bases(), '');
  }
});

test('a launch is unchanged with no key, an empty list or other branches, and a malformed value is refused by name', () => {
  const p = launchProject();
  for (const value of [undefined, [], ['staging']]) {
    p.declare({ ...allow, protected: value });
    assert.equal(launch(p, { preflight: true }), null, JSON.stringify(value));
  }
  for (const value of ['main', null, ['feat/*'], [7]]) {
    p.declare({ ...allow, protected: value });
    const e = caught(() => launch(p));
    assert.equal(e?.code, 'protected-target', JSON.stringify(value));
    assert.ok(e.message.includes('integration.protected'), e.message);
    assert.deepEqual(journals(p.dir), []);
  }
  p.declare({ ...allow, protected: [] });
  assert.equal(typeof launch(p).launch, 'string');
});
