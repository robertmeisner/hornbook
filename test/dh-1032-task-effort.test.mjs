// DH-1032: a task card's optional effort, the per-run workflow source a hornbook-task run applies it with, the line the
// run preparation prints, and the folder's removal on both launch routes.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';
import { fileURLToPath } from 'node:url';
import { TEST_TMP } from './temp-root.mjs';
import { rewriteEffort, preflightReport, prepareRun, runWorkflow } from '../src/archon.mjs';
import { fixtures, git, ledgerTip, run, task, taskPath } from './backlog-helpers.mjs';
import { variantFile } from '../src/provider-profiles.mjs';
import { hashFile, readJson, writeFile, writeJson } from '../src/util.mjs';
import { placeStandIn } from './stand-in-binary.mjs';

const ACTOR = 'claude:tester';
const ID = `T-${process.pid}${randomBytes(4).readUInt32BE()}`;
const BRANCH = `hb/task/${ID}`;
const PLATFORM = `${process.platform}-${process.arch}`;

// A private os.tmpdir() for this file: a cleanup assertion must not see another suite's folders.
const OS_TMP = fs.mkdtempSync(path.join(TEST_TMP, 'os-tmp-'));
for (const v of ['TMPDIR', 'TMP', 'TEMP']) process.env[v] = OS_TMP;
after(() => fs.rmSync(OS_TMP, { recursive: true, force: true, maxRetries: 10 }));
const leftoverSources = () => fs.readdirSync(OS_TMP).filter((f) => f.startsWith('hb-workflow-source-'));

// A linked node binary under tools/archon/ is the stand-in Archon; a --require shim answers its run list.
const archonRoot = fs.mkdtempSync(path.join(TEST_TMP, 'hb-effort-archon-'));
const home = path.join(archonRoot, 'home');
const bin = path.join(home, `.dev-harness/tools/archon/test/${path.basename(process.execPath)}`);
fs.mkdirSync(path.dirname(bin), { recursive: true });
placeStandIn(bin);
const shim = path.join(archonRoot, 'shim.cjs');
fs.writeFileSync(shim, `if (/[\\\\/]tools[\\\\/]archon[\\\\/]/.test(process.execPath)) {
  const out = (o) => require('fs').writeSync(1, JSON.stringify(o));
  const [sub] = process.argv.slice(2);
  if (sub === 'runs' || sub === 'status') out({ runs: [] });
  process.exit(0);
}`);

// Runs fn with the stand-in Archon in place and every console.error line captured.
function standIn(fn, errs = []) {
  const saved = { HB_HOME: process.env.HB_HOME, NODE_OPTIONS: process.env.NODE_OPTIONS, error: console.error };
  process.env.HB_HOME = home;
  process.env.NODE_OPTIONS = `--require="${shim.replaceAll('\\', '/')}"`;
  console.error = (...args) => errs.push(args.join(' '));
  try { return fn(); } finally {
    console.error = saved.error;
    for (const k of ['HB_HOME', 'NODE_OPTIONS']) { const v = saved[k]; if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }
}
async function standInAsync(fn) {
  const saved = { HB_HOME: process.env.HB_HOME, NODE_OPTIONS: process.env.NODE_OPTIONS };
  process.env.HB_HOME = home;
  process.env.NODE_OPTIONS = `--require="${shim.replaceAll('\\', '/')}"`;
  try { return await fn(); } finally {
    for (const k of ['HB_HOME', 'NODE_OPTIONS']) { const v = saved[k]; if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }
}

// The release's rendered hornbook-task workflow: the top-level and review efforts are the manifest level, while a model
// mapping gave fix another one. A lower card level replaces only the first, a higher one the first two (DH-2834).
const workflow = ({ releaseEffort = 'max', mapped = 'medium', review = releaseEffort } = {}) => `name: hornbook-task
description: effort fixture
provider: codex
model: test
effort: ${releaseEffort}
nodes:
  - id: provenance # hb:gate
    bash: "true"

  - id: implement
    provider: codex
    model: test
    loop:
      max_iterations: 1
      prompt: "implement"

  - id: review
    provider: codex
    model: test
    effort: ${review}
    prompt: "review"

  - id: fix
    provider: codex
    model: test
    effort: ${mapped}
    prompt: "fix"
`;

const commit = (dir, message) => {
  git(dir, 'add', '-A');
  git(dir, 'commit', '-qm', message);
  return git(dir, 'rev-parse', 'HEAD');
};

// A project whose active release rel-B runs hornbook-task at archon.effort, with the task card's effort as given. The task
// branch on origin holds the same ledger, so the managed preflight passes; the release and the installed tree hold the
// same workflow, so a rewritten copy can be compared with both.
function build({ effort, releaseEffort = 'max', mapped = 'medium', review } = {}) {
  const root = fs.mkdtempSync(path.join(TEST_TMP, 'hb-effort-'));
  const remote = path.join(root, 'remote.git');
  git(root, 'init', '-q', '--bare', '-b', 'main', remote);
  const project = path.join(root, 'p');
  git(root, 'clone', '-q', remote, project);
  fs.mkdirSync(path.join(project, '.harness/bin'), { recursive: true });
  fs.writeFileSync(path.join(project, '.git/info/exclude'), '.harness/bin/\n.harness/stub.json\n.harness/active.json\n');
  fs.writeFileSync(path.join(project, '.harness/.gitignore'), 'releases/\n');
  fs.writeFileSync(path.join(project, 'README.md'), 'readme\n');
  fs.writeFileSync(path.join(project, '.harness/ledger.json'), JSON.stringify({ release: 'rel-B', files: {} }));
  const head = commit(project, 'release B');
  git(project, 'push', '-q', 'origin', 'main', `main:refs/heads/${BRANCH}`);
  fs.writeFileSync(path.join(project, '.harness/active.json'), JSON.stringify({ release: 'rel-B', history: [] }));
  const release = path.join(project, '.harness/releases/rel-B');
  fs.mkdirSync(path.join(release, 'archon/hornbook/hornbook-task'), { recursive: true });
  fs.writeFileSync(path.join(release, 'archon/hornbook/hornbook-task/hornbook-task.yaml'), workflow({ releaseEffort, mapped, review }));
  fs.writeFileSync(path.join(release, 'release.json'), JSON.stringify({
    id: 'rel-B', archon: { effort: releaseEffort }, tools: { archon: { version: 'test', bin: { [PLATFORM]: path.basename(process.execPath) } } },
  }));
  const installedDir = path.join(project, '.archon/workflows/hornbook/hornbook-task');
  fs.mkdirSync(installedDir, { recursive: true });
  fs.writeFileSync(path.join(installedDir, 'hornbook-task.yaml'), workflow({ releaseEffort, mapped, review }));
  fs.writeFileSync(path.join(project, '.harness/bin/task.mjs'), `import fs from 'node:fs';
const stub = JSON.parse(fs.readFileSync(new URL('../stub.json', import.meta.url), 'utf8'));
process.stdout.write(JSON.stringify(stub[process.argv[2]]));
`);
  const claim = { actor: { id: ACTOR }, baseline: head };
  fs.writeFileSync(path.join(project, '.harness/stub.json'), JSON.stringify({
    status: { id: ID, claim, batchBaseline: head },
    show: { id: ID, version: 'f'.repeat(64), derived: { version: 'f'.repeat(64), claim, batchBaseline: head, gates: [{ into: 'IMPLEMENTING', ok: true }] },
      meta: { title: 'Effort fixture', integration: '', ...(effort && { effort }) },
      sections: { description: 'd', scope: 's', excluded: 'e', acceptance: [{ text: 'a' }], dod: [{ text: 'd' }], plan: 'p' } },
  }));
  return { root, project };
}

const SETUPS = new Map();
const fixture = (opts = {}) => {
  const key = JSON.stringify(opts);
  if (!SETUPS.has(key)) SETUPS.set(key, build(opts));
  // Each test gets its own copy, so one test's runs never see another's folders or journal.
  const to = fs.mkdtempSync(path.join(TEST_TMP, 'hb-effort-copy-'));
  fs.cpSync(SETUPS.get(key).root, to, { recursive: true, preserveTimestamps: true });
  const project = path.join(to, 'p');
  // The bare remote is inside the copy too; the clone's origin still names the original path.
  git(project, 'remote', 'set-url', 'origin', path.join(to, 'remote.git'));
  return { root: to, project, installedFile: path.join(project, '.archon/workflows/hornbook/hornbook-task/hornbook-task.yaml') };
};

// The effort a card names, placed first in its front matter; '' is an absent value, which the task script accepts.
const withEffort = (text, value) => text.replace(/^---\n/, `---\neffort: ${value}\n`);

test('saving an effort outside the levels is refused and writes nothing; a valid level keeps the version and approval', () => {
  const { remote, project } = fixtures.ready();
  const file = taskPath(project, 'DH-1');
  const original = fs.readFileSync(file, 'utf8');
  const before = task(project, ['show', 'DH-1', '--json']);
  assert.equal(before.meta.effort, undefined);
  const tip = ledgerTip(remote);
  fs.writeFileSync(file, withEffort(original, 'extreme'));
  const refused = run(project, ['save', 'DH-1'], { as: 'claude:coord' });
  assert.equal(refused.status, 1, refused.stdout);
  assert.match(refused.stderr, /names effort "extreme" on its card; use one of low, medium, high, xhigh, max/);
  assert.equal(ledgerTip(remote), tip, 'a refused save writes nothing');
  assert.equal(task(project, ['show', 'DH-1', '--json']).version, before.version);
  // An empty value reads as absent: it saves like a card without the field.
  fs.writeFileSync(file, withEffort(original, "''"));
  assert.equal(run(project, ['save', 'DH-1'], { as: 'claude:coord' }).status, 0);
  // A valid level is not a versioned field: the version stays, so the grill, reviews and READY approval still count.
  fs.writeFileSync(file, withEffort(original, 'high'));
  assert.equal(run(project, ['save', 'DH-1'], { as: 'claude:coord' }).status, 0);
  const after = task(project, ['show', 'DH-1', '--json']);
  assert.equal(after.meta.effort, 'high');
  assert.equal(after.version, before.version);
  const status = task(project, ['status', 'DH-1', '--json']);
  assert.equal(status.stage, 'READY');
  assert.equal(status.gates.find((g) => g.into === 'READY').ok, true);
});

test('a lower card replaces the top-level effort, keeps the review and a mapped step, and changes only effort values', () => {
  const source = workflow({ releaseEffort: 'max', mapped: 'medium' });
  const out = rewriteEffort(source, { from: 'max', to: 'high' });
  const [before, after] = [source.split('\n'), out.split('\n')];
  assert.equal(after.length, before.length);
  const diffs = before.map((line, i) => [i + 1, line, after[i]]).filter(([, a, b]) => a !== b);
  assert.deepEqual(diffs, [[5, 'effort: max', 'effort: high']]);
  assert.match(out, /^ {4}effort: medium$/m, 'the mapped step keeps its own effort');
  assert.equal(rewriteEffort(source, { from: 'max', to: 'max' }), source);
});

// The built workflow's shape: a loop on the workflow's own line, then three rounds of review and fix, round 2 with a fresh twin.
const REVIEWS = ['review-r1', 'review-r2', 'review-fresh-r2', 'review-r3'];
const FIXES = ['fix-r1', 'fix-r2', 'fix-r3'];
const rounds = (run, review) => `name: hornbook-task
effort: ${run}
nodes:
  - id: implement
    loop:
      prompt: "implement"
${REVIEWS.map((id) => `
  - id: ${id}
    # hb:about Reads the change.
    depends_on: [implement]
${review ? `    effort: ${review}\n` : ''}    prompt: |
      effort: ${run}
`).join('')}${FIXES.map((id) => `
  - id: ${id}
    effort: ${run}
    prompt: "fix"
`).join('')}`;
const topEffort = (text) => text.match(/^effort: (\S+)$/m)[1];
const ownEffort = (text, id) => text.split(`  - id: ${id}\n`)[1].split('\n  - id: ')[0].match(/^ {4}effort: (\S+)$/m)?.[1];

test('a lower card keeps every review round at its planned level; a higher one raises the reviews at the run level', () => {
  const levels = ['low', 'medium', 'high', 'xhigh', 'max'];
  const bare = (text) => text.replace(/^(?: {4})?effort: .*\n/gm, '');
  for (const [f, from] of levels.entries()) for (const [t, to] of levels.entries()) for (const planned of [undefined, ...levels]) {
    const source = rounds(from, planned);
    const out = rewriteEffort(source, { from, to });
    const label = `run ${from}, card ${to}, review ${planned ?? 'without a line'}`;
    assert.equal(topEffort(out), to, label);
    for (const id of FIXES) assert.equal(ownEffort(out, id), to, `${label}: ${id}`);
    const own = planned && planned !== from;
    for (const id of REVIEWS) assert.equal(ownEffort(out, id) ?? topEffort(out), own ? planned : t < f ? from : to, `${label}: ${id}`);
    assert.equal(bare(out), bare(source), `${label}: only effort lines change`);
    if (t < f) assert.match(out, /- id: review-r1\n {4}# hb:about .*\n/, 'the comment stays directly under the step');
  }
});

for (const [effort, releaseEffort, review] of [['low', 'high', 'high'], ['high', 'low', 'xhigh']]) {
  test(`preflight and launch name a review at ${review} beside a build the card sets to ${effort}`, () => {
    const { project } = fixture({ effort, releaseEffort, review });
    const report = standIn(() => preflightReport(project, 'hornbook-task', { task: ID, actor: ACTOR, env: process.env, auth: () => ({}) }));
    const errs = [];
    const prep = standIn(() => prepareRun(project, 'hornbook-task', '', { task: ID, actor: ACTOR }), errs);
    try {
      for (const lines of [report.lines, errs]) assert.ok(lines.includes(`effort: ${effort} (task ${ID}); review at ${review}`), lines.join('\n'));
      assert.equal(prep.env.HB_RUN_EFFORT, `${effort} (task ${ID})`);
      const held = fs.readFileSync(path.join(prep.workflowSourceDir, '.archon/workflows/hornbook/hornbook-task/hornbook-task.yaml'), 'utf8');
      assert.deepEqual([topEffort(held), ownEffort(held, 'review')], [effort, review]);
    } finally { fs.rmSync(prep.workflowSourceDir, { recursive: true, force: true }); }
  });
}

test('a card effort high launches from a temporary workflow source with the build at high and the review at max, and leaves the installed tree alone', () => {
  const { project, installedFile } = fixture({ effort: 'high' });
  const installed = fs.readFileSync(installedFile);
  const errs = [];
  const prep = standIn(() => prepareRun(project, 'hornbook-task', '', { task: ID, actor: ACTOR }), errs);
  // The per-run source follows the branch and base, so the managed delivery launch still reads its branch from where[1].
  assert.deepEqual(prep.where.slice(-2, -1), ['--workflow-source']);
  const dir = prep.where.at(-1);
  assert.equal(prep.workflowSourceDir, dir);
  assert.equal(prep.deliveryLaunch.branch, prep.where[1]);
  assert.match(prep.deliveryLaunch.branch, /^hb\/hornbook-task-\d+$/);
  const held = fs.readFileSync(path.join(dir, '.archon/workflows/hornbook/hornbook-task/hornbook-task.yaml'), 'utf8');
  const [before, after] = [workflow({ releaseEffort: 'max', mapped: 'medium' }).split('\n'), held.split('\n')];
  assert.deepEqual(before.map((line, i) => [line, after[i]]).filter(([a, b]) => a !== b), [['effort: max', 'effort: high']]);
  // The installed tree and the release stay byte-identical.
  assert.deepEqual(fs.readFileSync(installedFile), installed);
  assert.equal(fs.readFileSync(path.join(project, '.harness/releases/rel-B/archon/hornbook/hornbook-task/hornbook-task.yaml'), 'utf8'), workflow({ releaseEffort: 'max', mapped: 'medium' }));
  // The printed line names the applied level and its source, and the level the review keeps.
  assert.ok(errs.includes(`effort: high (task ${ID}); review at max`), errs.join('\n'));
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a card without the field launches the installed workflow unchanged at the manifest level, with no temporary folder', () => {
  const { project } = fixture();
  const errs = [];
  const prep = standIn(() => prepareRun(project, 'hornbook-task', '', { task: ID, actor: ACTOR }), errs);
  assert.equal(prep.where.includes('--workflow-source'), false);
  assert.equal(prep.workflowSourceDir, null);
  assert.deepEqual(leftoverSources(), []);
  assert.ok(errs.includes('effort: max (manifest)'), errs.join('\n'));
});

for (const effort of [undefined, 'medium']) {
  test(`profiled preflight and launch report the ${effort ? 'card' : 'loop'} effort`, () => {
    const { project, root } = fixture({ effort, releaseEffort: 'high' });
    const release = path.join(project, '.harness/releases/rel-B');
    const file = path.join(release, 'release.json');
    const name = 'hornbook-task';
    const variant = variantFile(release, 'build', name);
    writeFile(variant, workflow({ releaseEffort: 'low', mapped: 'high' }));
    const codexHome = path.join(root, 'codex');
    writeJson(path.join(codexHome, 'auth.json'), { tokens: { access_token: 'synthetic', account_id: 'fixture' } });
    const profile = { id: 'build', providers: ['codex'], accounts: { codex: { codexHome } }, variants: { [name]: hashFile(variant) } };
    const providerProfiles = { runtime: 'profile-selection', failover: false, profiles: [profile] };
    const pick = { provider: 'codex', model: 'test' };
    profile.models = { [name]: { implement: pick, review: pick, fix: pick } };
    profile.gates = { [name]: ['provenance'] };
    profile.sessions = { [name]: {} };
    writeJson(path.join(release, 'provider-profiles.json'), providerProfiles);
    writeJson(file, { ...readJson(file), providerProfiles });
    const options = { task: ID, actor: ACTOR };
    const report = standIn(() => preflightReport(project, name, { ...options, auth: () => ({ codex: true }) }));
    const errs = [];
    const prep = standIn(() => prepareRun(project, name, '', options), errs);
    try {
      const expected = effort ? `effort: medium (task ${ID})` : 'effort: low (profile build)';
      for (const lines of [report.lines, errs]) assert.ok(lines.includes(expected), lines.join('\n'));
      // The run's provenance gate reads the same level and source from the run environment (DH-2274).
      assert.equal(prep.env.HB_RUN_EFFORT, expected.slice('effort: '.length));
    } finally {
      if (prep.workflowSourceDir) fs.rmSync(prep.workflowSourceDir, { recursive: true, force: true });
    }
  });
}

test('a hand-edited effort outside the levels refuses the run before any launch', () => {
  const { project } = fixture({ effort: 'impossible' });
  assert.throws(() => standIn(() => prepareRun(project, 'hornbook-task', '', { task: ID, actor: ACTOR })), /names effort "impossible" on its card; use one of low, medium, high, xhigh, max/);
  assert.deepEqual(leftoverSources(), []);
});

test('the deliver route removes the temporary workflow source when the run ends, and preflight prints the line', async () => {
  const { project } = fixture({ effort: 'high' });
  const report = standIn(() => preflightReport(project, 'hornbook-task', { task: ID, actor: ACTOR, env: process.env, auth: () => ({}) }));
  assert.ok(report.lines.includes(`effort: high (task ${ID}); review at max`), report.lines.join('\n'));
  assert.deepEqual(leftoverSources(), [], 'a preflight writes no temporary folder');
  // runWorkflow is the deliver route: the stand-in Archon never names a run, so the launch ends and its folder is removed.
  await standInAsync(() => assert.rejects(runWorkflow(project, 'hornbook-task', '', { task: ID, actor: ACTOR, noWorktree: true }), /cannot tell which run this was/));
  assert.deepEqual(leftoverSources(), []);
});

// The supervisor route: the detached launcher hands the folder to the supervisor, which removes it on its exit.
test('the supervisor removes the temporary workflow source handed to it when the run ends', async () => {
  const { project } = fixture({ effort: 'high' });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hb-workflow-source-'));
  const file = path.join(dir, '.archon/workflows/hornbook/hornbook-task/hornbook-task.yaml');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, 'effort: high\n');
  const detach = fileURLToPath(new URL('../src/detach.mjs', import.meta.url));
  const spec = {
    launch: 't', token: randomBytes(12).toString('hex'), host: os.hostname(), project, bin: process.execPath, workflow: 'hornbook-selftest',
    args: ['--no-worktree', 'x'], argv: ['-e', '0'], limits: {}, dayBefore: {}, ledgerBefore: null,
    log: path.join(OS_TMP, 'supervisor.log'), workflowSourceDir: dir,
    timing: { confirmMs: 60000, pollMs: 50, heartbeatMs: 100, spendMs: 5000, readMs: 5000 },
  };
  const child = spawn(process.execPath, [detach, '--supervise'], { cwd: project, stdio: ['pipe', 'ignore', 'ignore'], windowsHide: true });
  const exited = new Promise((resolve) => child.on('exit', resolve));
  child.stdin.end(JSON.stringify(spec));
  assert.equal(await exited, 0);
  assert.equal(fs.existsSync(dir), false, 'the supervisor removed the folder');
});
