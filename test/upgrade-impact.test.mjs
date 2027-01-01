import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { buildRelease, builderIdentity, lockProject } from '../src/build.mjs';
import { stageSetup } from '../src/apply.mjs';
import { activate, install, readActive, releasePath } from '../src/project.mjs';
import { sha256, treeHash, walk, writeJson } from '../src/util.mjs';
import { commitOnTaskBranch, fixtures, git, importCommits, receiptFile, snapshot, task, taskFile, tmp, writeJsonFile } from './backlog-helpers.mjs';
import * as state from '../components/backlog/lib/state.mjs';
import { readLedger } from '../components/backlog/lib/ledger.mjs';
import { hostRelease } from '../src/host.mjs';
import { formatImpact, previewUpgrade } from '../src/upgrade-impact.mjs';
import { compareTasks, deriveFacts } from '../src/upgrade-findings.mjs';
import { checkLedger, ledgerInputs } from '../src/upgrade.mjs';
import { previewGit } from '../src/upgrade-preview-git.mjs';
import { runRoute } from '../src/task-branch.mjs';
import { snapshotDir } from '../src/resolve.mjs';
import { RELEASE_LOCK } from '../src/names.mjs';

const root = path.resolve(import.meta.dirname, '..');
const shipped = path.join(root, 'components/backlog');
const marker = 'PRIVATE_MARK';
const refusal = 'pinned backlog reader refused: ';
const declined = 'unsafe or unavailable local Git configuration: ';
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
let template;
async function reviewed() {
  template ??= await buildReview();
  return snapshot('upgrade preview', () => template);
}

async function buildReview() {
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

const waiting = /^hb: still working: ([A-Za-z ]+) \(\d+ s so far; \d+ s in this step\)$/;

const stamp = dir => treeHash(dir, walk(dir, new Set()), file => {
  const stat = fs.lstatSync(file);
  return stat.mtimeMs + ':' + (stat.isSymbolicLink() ? fs.readlinkSync(file) : sha256(fs.readFileSync(file)));
});
function cli(p, args, expected = 0, project = p, config = {}) {
  const home = tmp(), scratch = tmp(), trace = path.join(tmp(), 'trace.cjs');
  const children = trace + '.events', said = trace + '.stderr';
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
    let late = process.env.TEST_LATE_GIT;
    cp.exec = cp.execFile = cp.execSync = cp.execFileSync = cp.spawn = cp.fork = refuse;
    cp.spawnSync = function spawnSync(command, args, opts) {
      const env = opts.env || process.env;
      if (command !== 'git' || ['fetch','push','clone'].includes(args[0]) || env.GIT_ALLOW_PROTOCOL !== '' || env.GIT_OPTIONAL_LOCKS !== '0') refuse();
      if (env.GIT_NO_LAZY_FETCH !== '1' || env.GIT_TRACE !== '0' || env.GIT_TRACE2_EVENT !== '0') refuse();
      if (env.TEST_SYSTEM_ATTRIBUTES && ['diff', 'diff-tree'].includes(args[0]) && env.GIT_ATTR_NOSYSTEM !== '1') refuse();
      if (opts.windowsHide !== true) refuse();
      opts = { ...opts, env: { ...env, GIT_TRACE2_EVENT: ${JSON.stringify(children)} } };
      if (late && args[0] === late) {
        late = null;
        // Blocks hb as a slow Git call does, until its error output holds two waiting lines.
        const end = Date.now() + 30000;
        while (fs.readFileSync(${JSON.stringify(said)}, 'utf8').split('still working').length < 3) {
          if (Date.now() > end) { console.error('no second waiting line while a Git call ran'); process.exit(92); }
          Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
        }
      }
      const result = start.call(this, command, args, opts);
      // Git has no override for its compiled-in system attributes path.
      if (env.TEST_SYSTEM_ATTRIBUTES && args.join(' ') === 'var GIT_ATTR_SYSTEM' && result.status === 0) {
        result.stdout = env.TEST_SYSTEM_ATTRIBUTES + '\\n';
      }
      return result;
    };
    require('node:module').syncBuiltinESMExports();
  `);
  const env = { ...process.env, HB_STILL_WORKING_MS: '86400000', ...config, HB_HOME: home, HOME: home, USERPROFILE: home, TMPDIR: scratch, TMP: scratch, TEMP: scratch,
    GIT_TRACE: path.join(home, 'trace'), GIT_TRACE2_EVENT: path.join(home, 'events'), NODE_DISABLE_COMPILE_CACHE: '1' };
  const snapshot = () => [stamp(p), stamp(home), fs.readdirSync(scratch)];
  const before = snapshot();
  const errors = fs.openSync(said, 'w');
  const r = spawnSync(process.execPath, ['--import', pathToFileURL(trace).href, path.join(root, 'bin/hb.mjs'), 'upgrade', ...args, '--project', project],
    { cwd: p, encoding: 'utf8', env, windowsHide: true, stdio: ['ignore', 'pipe', errors] });
  fs.closeSync(errors);
  r.stderr = fs.readFileSync(said, 'utf8');
  assert.deepEqual(snapshot(), before, r.stderr);
  if (fs.existsSync(children)) {
    const events = fs.readFileSync(children, 'utf8').trim().split('\n').map(line => JSON.parse(line));
    assert.deepEqual(events.filter(e => e.event === 'child_start').map(e => e.child_class), []);
  }
  assert.doesNotMatch(r.stdout + r.stderr, /PRIVATE_MARK|UNSAFE_ATTEMPT|https?:\/\//);
  assert.ok(!(r.stdout + r.stderr).includes(p));
  assert.equal(r.status, expected, r.stderr + r.stdout);
  const lines = r.stderr.split('\n').filter(line => line.includes('still working'));
  if (config.TEST_LATE_GIT) assert.ok(lines.some(line => waiting.exec(line)?.[1] === 'looking for Git attribute files'), r.stderr);
  else assert.deepEqual(lines, []);
  for (const line of lines) assert.match(line, waiting, 'fixed words and times only');
  return r.stdout;
}

test('claimed review and binding on a pinned preview without an installed candidate', async () => {
  const { project: p, head, claim, receipt, reader, remote } = await reviewed();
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
  assert.match(text, /hb upgrade [^\n]*--accept <fingerprint>/);
  assert.doesNotMatch(text, /cannot be accepted/);
  const reads = (before, after) => formatImpact({ ...result, changes: [{ ...change, before: { ...change.before, stage: before }, after: { ...change.after, stage: after } }] });
  for (const [before, after] of [['REVIEW', 'DONE'], ['DONE', 'VERIFY'], ['CLOSED', 'IDEA']]) {
    assert.match(reads(before, after), /cannot be accepted: DH-1 would finish or open again/);
    assert.doesNotMatch(reads(before, after), /--accept/);
  }
  assert.doesNotMatch(reads('REVIEW', 'REVIEW'), /accept/, 'a finding alone changes no stage');
  git(p, 'update-ref', 'refs/heads/another', 'HEAD');
  const moved = await previewUpgrade(p);
  assert.notEqual(moved.refsDigest, result.refsDigest);
  assert.deepEqual({ ...moved, refsDigest: result.refsDigest }, result);
  // An accepted should remains owed even when the candidate stops requiring adjudication.
  const decision = { subject: 'code', dispositions: [{ receipt, finding: 'F1', disposition: 'accepted' }] };
  git(p, 'remote', 'set-url', 'origin', remote);
  task(p, ['record', 'DH-1', 'adjudication', '--file', writeJsonFile(tmp(), 'decision.json', decision)], { as: 'claude:coord' });
  git(p, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
  const owed = await previewUpgrade(p);
  assert.equal(owed.status, 'changes', owed.reason);
  assert.deepEqual(owed.changes[0].findings, findings.slice(1));
  assert.equal(owed.changes[0].after.stage, 'REVIEW');
});

test('linked checkout reads the private ledger and task tip, and refuses an older unsplit reader', async () => {
  const { project: p, head, reader } = await reviewed();
  const ledger = git(p, 'rev-parse', 'origin/hb/backlog');
  const remotes = path.join(reader, 'lib/remotes.mjs');
  fs.writeFileSync(remotes, fs.readFileSync(remotes, 'utf8').replace('export const SPLIT_ROUTING = 1;', 'export const SPLIT_ROUTING = 0;')
    .replace('(model.route ?? originRoute).ref(branch)', 'originRoute.ref(branch)'));
  manifest(p, '1.0.2', reader);
  const old = await buildRelease(p);
  install(p, old.dir);
  commitSetup(p);
  activate(p, 'fixture-1.0.0');
  manifest(p, '1.0.3');
  await lockProject(p);
  const remote = tmp();
  git(remote, 'init', '-q', '--bare');
  git(p, 'remote', 'add', 'private', remote);
  const file = path.join(p, 'harness.json');
  writeJson(file, { ...JSON.parse(fs.readFileSync(file)), workflowRemote: 'private' });
  commitSetup(p);
  const route = runRoute(p);
  for (const [name, tip] of [['hb/backlog', ledger], ['hb/task/DH-1', head], ['main', 'HEAD']]) {
    git(p, 'update-ref', route.ref(name), tip);
    git(p, 'update-ref', 'refs/remotes/origin/' + name, 'HEAD~2');
  }
  const link = path.join(tmp(), 'linked');
  git(p, 'worktree', 'add', '-q', '--detach', link, 'HEAD');
  for (const file of ['harness.lock.json', '.harness/releases']) fs.cpSync(path.join(p, file), path.join(link, file), { recursive: true });
  const result = await previewUpgrade(link);
  assert.equal(result.status, 'changes', result.reason);
  assert.equal(result.route, 'private:' + route.key);
  assert.equal(result.ledger, ledger);
  assert.equal(result.integration, git(p, 'rev-parse', 'HEAD'));
  for (const side of ['before', 'after']) assert.equal(result.changes[0][side].taskTip, head);
  const incompatible = await previewUpgrade(link, { candidate: old.id });
  assert.equal(incompatible.status, 'unavailable');
  assert.match(incompatible.reason, /incompatible.*private/);
  // An ordinary upgrade is the way off that reader, which knows only origin. From a current one it judges the private tip.
  await checkLedger(p, { release: old.id }, releasePath(p, 'fixture-1.0.0'));
  const current = tmp();
  fs.cpSync(shipped, path.join(current, 'bin'), { recursive: true });
  await assert.rejects(checkLedger(p, readActive(p), current), /DH-1: active stage REVIEW, candidate stage VERIFY/);
});

test('a preview works out the tasks once when both readers have the same files, and twice when they differ', async () => {
  const { project: p } = fixtures.at('ACCEPTANCE');
  const [old, same, other] = ['', '', '// another reader\n'].map((more) => {
    const dir = tmp(), file = path.join(dir, 'bin/lib/state.mjs');
    fs.cpSync(shipped, path.join(dir, 'bin'), { recursive: true });
    const counted = fs.readFileSync(file, 'utf8').replace(/^export function buildModel\(.*\{$/m, '$& globalThis.hbPasses = (globalThis.hbPasses ?? 0) + 1;');
    fs.writeFileSync(file, counted + more);
    return dir;
  });
  const preview = async (candidate) => {
    globalThis.hbPasses = 0;
    const result = await checkLedger(p, { release: 'fixture-1.0.0' }, candidate, { preview: true, activeDir: old });
    return { result, passes: globalThis.hbPasses };
  };
  try {
    const twice = await preview(other);
    assert.deepEqual(twice, { result: { changes: [], gaps: [] }, passes: 2 });
    assert.deepEqual(await preview(same), { ...twice, passes: 1 });
  } finally { delete globalThis.hbPasses; }
});

test('evidence distinguishes agreement, no local backlog and equal VERIFY stages with unavailable history', async () => {
  const { project: p } = fixtures.at('ACCEPTANCE');
  manifest(p, '1.0.0');
  install(p, (await buildRelease(p)).dir);
  commitSetup(p);
  const ledger = git(p, 'rev-parse', 'origin/hb/backlog');
  git(p, 'update-ref', '-d', 'refs/remotes/origin/hb/backlog');
  git(p, 'update-ref', '-d', 'refs/remotes/origin/main');
  const result = await previewUpgrade(p);
  assert.equal(result.status, 'agreement', result.reason);
  assert.equal(result.ledger, ledger);
  assert.deepEqual(result.changes, []);
  const sentinel = path.join(tmp(), marker);
  const system = path.join(tmp(), 'gitconfig');
  const helper = 'echo attempted > "' + sentinel.replaceAll('\\', '/') + '"';
  for (const key of ['diff.astextplain.textconv', 'filter.lfs.clean', 'filter.lfs.smudge', 'filter.lfs.process']) {
    git(p, 'config', '--file', system, key, helper);
  }
  const windows = { GIT_CONFIG_NOSYSTEM: '0', GIT_CONFIG_SYSTEM: system };
  const withDrivers = (exit = 0, config = windows) => JSON.parse(cli(p, ['--preview', '--json'], exit, p, config));
  assert.deepEqual(withDrivers(), result);
  // What git lfs install writes for a person, whether or not a project uses LFS.
  const personal = { GIT_CONFIG_GLOBAL: system };
  assert.deepEqual(withDrivers(0, personal), result);
  windows.TEST_SYSTEM_ATTRIBUTES = path.join(tmp(), 'gitattributes');
  const documents = '# System document conversions\n*.doc diff=astextplain\n*.DOC diff=astextplain\n*.docx diff=astextplain\n';
  fs.writeFileSync(windows.TEST_SYSTEM_ATTRIBUTES, documents);
  assert.deepEqual(withDrivers(), result);
  // LFS changes nothing, wherever its line stands. The line also matches the .txt file of the compared patch,
  // which the document rule for *.txt below shows.
  const lfs = '* filter=lfs diff=lfs merge=lfs -text\n';
  const attributes = path.join(p, '.gitattributes'), info = path.join(p, '.git/info/attributes');
  fs.writeFileSync(windows.TEST_SYSTEM_ATTRIBUTES, documents + lfs);
  fs.writeFileSync(info, lfs);
  assert.deepEqual(withDrivers(), result);
  fs.unlinkSync(info);
  fs.writeFileSync(attributes, lfs);
  assert.deepEqual(withDrivers(0, personal), result);
  git(p, 'add', '-f', '.gitattributes');
  fs.unlinkSync(attributes);
  assert.deepEqual(withDrivers(0, personal), result);
  git(p, 'rm', '-q', '--cached', '.gitattributes');
  // What git lfs install --local writes. Renormalizing matters only beside a registered document converter.
  fs.writeFileSync(attributes, lfs);
  for (const key of ['clean', 'smudge', 'process']) git(p, 'config', 'filter.lfs.' + key, helper);
  git(p, 'config', 'filter.lfs.required', 'true');
  git(p, 'config', 'merge.renormalize', 'true');
  assert.deepEqual(withDrivers(0, {}), result);
  assert.equal(withDrivers(1, personal).reason, declined + 'merge.renormalize');
  assert.ok(!fs.existsSync(sentinel));
  // No reader filters a file today; one that did would start no LFS command, not even one given with git -c.
  const filtered = () => spawnSync('git', ['hash-object', 'harness.json'], { cwd: p, windowsHide: true }).status;
  const inherited = `'filter.lfs.process=${helper}'`;
  process.env.GIT_CONFIG_PARAMETERS = inherited;
  try {
    assert.equal(await previewGit(p, filtered), 0);
    assert.ok(!fs.existsSync(sentinel));
    assert.equal(process.env.GIT_CONFIG_PARAMETERS, inherited);
    filtered();
    assert.ok(fs.existsSync(sentinel), 'outside the preview the command runs');
  } finally {
    delete process.env.GIT_CONFIG_PARAMETERS;
  }
  fs.unlinkSync(sentinel);
  fs.unlinkSync(attributes);
  git(p, 'config', '--remove-section', 'filter.lfs');
  git(p, 'config', '--unset', 'merge.renormalize');
  fs.writeFileSync(windows.TEST_SYSTEM_ATTRIBUTES, documents + '*.txt diff=astextplain\n');
  const converted = withDrivers(1);
  assert.equal(converted.reason, 'cannot rule out system conversion of a compared patch: attribute diff=astextplain');
  assert.equal(converted.changes, null);
  assert.equal(converted.ledger, ledger);
  fs.writeFileSync(windows.TEST_SYSTEM_ATTRIBUTES, documents + '"my notes" text=auto\n');
  assert.equal(withDrivers(1).reason, declined + 'attribute text');
  fs.writeFileSync(windows.TEST_SYSTEM_ATTRIBUTES, documents);
  windows.GIT_ATTR_NOSYSTEM = '1';
  assert.deepEqual(withDrivers(), result);
  delete windows.GIT_ATTR_NOSYSTEM;
  // Only a folder of a tracked or compared file can hold a rule that counts, so no other one is opened.
  const compared = git(p, 'ls-files', '*/DH-1.txt'), folder = path.posix.dirname(compared);
  fs.writeFileSync(path.join(p, '.git/info/exclude'), 'downloads/\n.gitattributes\n.GitAttributes\n');
  const rule = file => {
    fs.mkdirSync(path.join(p, path.dirname(file)), { recursive: true });
    fs.writeFileSync(path.join(p, file), '* diff=astextplain\n');
    return () => fs.unlinkSync(path.join(p, file));
  };
  const nested = 'deep/er/notes.md';
  rule(nested);
  git(p, 'add', nested);
  const beside = folder + '/.gitattributes';
  // The folder `deep` replaced by a link to one that holds only this attribute file.
  const linked = file => {
    const elsewhere = tmp(), real = path.join(p, 'deep');
    fs.mkdirSync(path.join(elsewhere, path.dirname(file)), { recursive: true });
    fs.writeFileSync(path.join(elsewhere, file), '* diff=astextplain\n');
    fs.renameSync(real, real + '-kept');
    fs.symlinkSync(elsewhere, real, 'junction');
    return () => { fs.unlinkSync(real); fs.renameSync(real + '-kept', real); };
  };
  for (const [name, prepare, counts] of [
    ['an ignored folder without a tracked or compared file', () => rule('downloads/pkg/.gitattributes'), false],
    ['ignored beside a tracked file', () => rule(beside), true],
    ['ignored in a folder that only holds folders of tracked files', () => rule('deep/.gitattributes'), true],
    ['another spelling', () => rule(folder + '/.GitAttributes'), true],
    ['only in the index', () => { const remove = rule(beside); git(p, 'add', '-f', beside); remove(); return () => git(p, 'rm', '-q', '--cached', beside); }, true],
    ['a tracked folder that is now a link to one with a rule', () => linked('.gitattributes'), true],
    ['such a link, with the rule in a folder of a tracked file behind it', () => linked('er/.gitattributes'), true],
    ['such a link, with the rule where no tracked file is', () => linked('other/.gitattributes'), false],
    // DH-3105: nothing lies behind such a link, so it is like a folder that is gone.
    ['a tracked folder that is now a link to itself', () => {
      const real = path.join(p, 'deep');
      fs.renameSync(real, real + '-kept');
      fs.symlinkSync(real, real, 'junction');
      return () => { fs.unlinkSync(real); fs.renameSync(real + '-kept', real); };
    }, false],
    ['beside a compared file that was deleted since', () => { git(p, 'rm', '-q', compared); return rule(beside); }, true],
    ['a compared file deleted since, its folder too', () => { fs.rmdirSync(path.join(p, folder)); return () => {}; }, false],
    ['there, when the folder is a repository of its own now', () => {
      const remove = rule(beside), inner = path.join(p, folder);
      git(inner, 'init', '-q');
      return () => { remove(); fs.rmSync(path.join(inner, '.git'), { recursive: true }); };
    }, true],
  ]) {
    const undo = prepare();
    if (counts) assert.equal(withDrivers(1).reason, declined + 'attribute diff=astextplain', name);
    else assert.deepEqual(withDrivers(), result, name);
    undo();
  }
  assert.ok(!fs.existsSync(sentinel), 'the converter never runs');
  // A missing commit fails a whole list of ranges in Git. The others are still read, and it alone stops nothing.
  const head = git(p, 'log', '-1', '--format=%H', '--', compared), absent = 'f'.repeat(40);
  const saved = process.env.GIT_CONFIG_GLOBAL;
  const remove = rule(beside);
  process.env.GIT_CONFIG_GLOBAL = system;
  try {
    const before = ranges => previewGit(p, (conversions, beforeDiff) => beforeDiff(ranges));
    await before([[absent, head]]);
    await assert.rejects(before([[absent, head], [head + '~1', head].map(rev => git(p, 'rev-parse', rev)), [absent, absent]]), { setting: 'attribute diff=astextplain' });
  } finally {
    if (saved === undefined) delete process.env.GIT_CONFIG_GLOBAL;
    else process.env.GIT_CONFIG_GLOBAL = saved;
  }
  remove();
  git(p, 'reset', '-q', '--hard');
  // One Git call that answers late: the lines come while it runs, and the answer is the same single JSON document.
  assert.deepEqual(withDrivers(0, { ...windows, HB_STILL_WORKING_MS: '50', TEST_LATE_GIT: 'ls-files' }), result);
  fs.writeFileSync(info, '* diff=astextplain\n');
  assert.equal(withDrivers(1).reason, declined + 'attribute diff=astextplain');
  git(p, 'config', 'diff.fixture.textconv', helper);
  fs.writeFileSync(info, '* diff=fixture\n');
  const named = cli(p, ['--preview'], 1);
  assert.ok(named.includes('(' + declined + 'diff.fixture.textconv)'), named);
  assert.doesNotMatch(named, /attempted/, 'the value of the setting stays private');
  assert.ok(!fs.existsSync(sentinel));
  git(p, 'config', '--unset', 'diff.fixture.textconv');
  // Git can name a remote after its address.
  git(p, 'config', 'remote.' + sentinel + '.promisor', 'true');
  assert.equal((await previewUpgrade(p)).reason, declined + 'remote.*.promisor');
  git(p, 'config', '--remove-section', 'remote.' + sentinel);
  fs.writeFileSync(path.join(p, '.git/shallow'), git(p, 'rev-parse', ledger + '~1') + '\n');
  const truncated = await previewUpgrade(p);
  assert.equal(truncated.status, 'unavailable');
  assert.match(truncated.reason, /ledger history/);
  assert.equal(truncated.ledger, ledger);
  assert.equal(truncated.changes, null);
  fs.writeFileSync(path.join(p, '.git/shallow'), git(p, 'rev-parse', 'HEAD') + '\n');
  const missing = JSON.parse(cli(p, ['--preview', '--json'], 1));
  assert.equal(missing.status, 'unavailable');
  assert.match(missing.reason, /history/);
  assert.deepEqual([missing.gaps[0].before.stage, missing.gaps[0].after.stage], ['VERIFY', 'VERIFY']);
  git(p, 'update-ref', '-d', 'refs/heads/hb/backlog');
  assert.equal(JSON.parse(cli(p, ['--preview', '--json'])).status, 'no backlog');
  assert.equal(withDrivers().status, 'no backlog');
  fs.writeFileSync(attributes, '* diff=astextplain\n');
  git(p, 'add', '-f', '.gitattributes');
  fs.unlinkSync(attributes);
  assert.equal(withDrivers(1).reason, declined + 'attribute diff=astextplain');
  assert.ok(!fs.existsSync(sentinel));
  const fresh = tmp();
  manifest(fresh, '1.0.0');
  assert.equal((await previewUpgrade(fresh)).status, 'no backlog');
});

test('evidence cut at the task tip hides no advance, and a cut below the task still allows an answer', async () => {
  const { project: p, head, receipt } = await reviewed();
  const base = git(p, 'rev-parse', head + '~1');
  const record = (type, body, as) => task(p, ['record', 'DH-1', type, '--file', writeJsonFile(tmp(), type + '.json', body)], { as });
  // Only a recheck needs Git to place it on the branch, so its finding is the one a cut can hide.
  record('adjudication', { subject: 'code', dispositions: ['F1', 'F2', 'F3'].map(finding => ({ receipt, finding, disposition: 'rejected', reason: 'not needed' })) }, 'claude:coord');
  record('recheck', { subject: 'code', head, coverage: [], findings: [{ id: 'S1+a/b%', severity: 'should', text: marker }] }, 'claude:reviewer');
  const recheck = task(p, ['history', '--task', 'DH-1', '--json']).history.find(r => r.type === 'recheck').receipt;
  const tip = commitOnTaskBranch(p, 'DH-1');
  record('review', { base, head: tip, findings: [] }, 'claude:reviewer');
  git(p, 'checkout', '-q', 'main');
  git(p, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
  const full = await previewUpgrade(p);
  assert.deepEqual(full.changes?.map(c => [c.before.stage, c.after.stage, c.advancesWhileClaimed, c.findings.map(f => f.ref)]),
    [['REVIEW', 'VERIFY', true, [recheck + '#S1+a%2Fb%25']]], full.reason);
  const cut = commit => fs.writeFileSync(path.join(p, '.git/shallow'), git(p, 'rev-parse', commit) + '\n');
  cut(tip);
  const hidden = JSON.parse(cli(p, ['--preview', '--json'], 1));
  assert.deepEqual([hidden.status, hidden.reason, hidden.changes], ['unavailable', 'history unavailable', []]);
  assert.deepEqual(hidden.gaps.map(g => [g.id, g.before.stage, g.after.stage]), [['DH-1', 'VERIFY', 'VERIFY']]);
  cut(base);
  assert.deepEqual(await previewUpgrade(p), full);
});

test('evidence from each kind of ancestry question counts only when no cut can hide the other answer', () => {
  const p = tmp();
  git(p, 'init', '-q');
  const tree = git(p, 'mktree', '--missing');
  fs.writeFileSync(path.join(p, 'resolution'), 'by hand');
  git(p, 'add', 'resolution');
  const resolution = git(p, 'write-tree');
  const commit = (name, ...parents) => git(p, '-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit-tree', name === 'resolved' ? resolution : tree, '-m', name, ...parents.flatMap(c => ['-p', c]));
  const root = commit('root'), base = commit('base', root), main = commit('main', base), side = commit('side', base), merge = commit('merge', side, main), resolved = commit('resolved', side, main);
  const alone = commit('alone');
  const d = { id: 'DH-1', stage: 'VERIFY', claim: null, inputs: {}, gates: [], open: { task: [], code: [], owed: [] } };
  const gaps = (cuts, ask) => {
    fs.writeFileSync(path.join(p, '.git/shallow'), cuts.map(c => c + '\n').join(''));
    const model = { tasks: new Map([['DH-1', {}]]), ask: state.asker(p) };
    const tasks = deriveFacts({ deriveTask: m => { ask(m.ask); return d; } }, model, p, false);
    return compareTasks(p, tasks, tasks, new Set()).gaps.map(g => g.reason);
  };
  const missing = ['history unavailable'];
  for (const [name, cuts, ask, expected] of [
    ['ancestor, descendant cut', [side], a => assert.equal(a.isAncestor(base, side), false), missing],
    ['ancestor, both cut below', [base], a => assert.equal(a.isAncestor(main, side), false), []],
    ['ancestor, cut elsewhere', [merge], a => assert.equal(a.isAncestor(main, side), false), []],
    ['ancestor, real root', [side], a => assert.equal(a.isAncestor(base, alone), false), []],
    ['ancestor, found', [base], a => assert.equal(a.isAncestor(base, merge), true), []],
    ['merge base, one side cut', [side], a => assert.equal(a.mergeBase(main, side), null), missing],
    ['merge base, other side cut', [main], a => assert.equal(a.mergeBase(main, side), null), missing],
    ['merge base, both cut below', [base], a => assert.equal(a.mergeBase(main, side), base), []],
    ['merge base, one contains the other', [main], a => assert.equal(a.mergeBase(side, merge), side), []],
    ['count, start cut', [main], a => assert.equal(a.revCount(main, base), 2), missing],
    ['count, cut below', [base], a => assert.equal(a.revCount(base, side), 1), []],
    ['line, cut inside', [side], a => assert.equal(a.firstParents(base, merge).length, 2), missing],
    ['remerge, cut below', [base], a => assert.equal(a.remergeClean(resolved), false), missing],
    ['remerge, cut elsewhere', [merge], a => assert.equal(a.remergeClean(resolved), false), []],
    ['line, cut below', [base], a => assert.equal(a.firstParents(base, merge).length, 2), []],
  ]) assert.deepEqual(gaps(cuts, ask), expected, name);
});

test('only tasks finished on both sides can omit missing evidence', () => {
  const task = stage => ({ stage, facts: { stage }, blocking: new Set(), commits: new Set(), denied: new Set() });
  const absent = 'f'.repeat(40);
  const closed = { ...task('CLOSED'), commits: new Set([absent]), patches: [absent + ' ' + absent] };
  const done = { ...task('DONE'), gap: true };
  const before = new Map([['DH-1', closed], ['DH-2', done], ['DH-3', task('REVIEW')], ['DH-4', done]]);
  const after = new Map([['DH-1', closed], ['DH-2', closed], ['DH-3', task('VERIFY')], ['DH-4', { facts: null, commits: new Set(), denied: new Set() }]]);
  const patches = new Set();
  const result = compareTasks(root, before, after, patches);
  assert.deepEqual(result.gaps.map(g => g.id), ['DH-4']);
  assert.deepEqual(result.changes.map(c => c.id), ['DH-2', 'DH-3']);
  assert.equal(patches.size, 0);
  // Another finished stage is reported from the two stages alone, and nothing is said about the rest.
  assert.deepEqual(result.changes[0], { id: 'DH-2', before: { stage: 'DONE' }, after: { stage: 'CLOSED' }, direction: 'closed', advancesWhileClaimed: false, findings: [] });
  assert.equal(formatImpact({ status: 'changes', changes: result.changes.slice(0, 1), gaps: [] }).split('\nActive ')[0], [
    'Upgrade preview — changes', 'DH-2 DONE -> CLOSED (closed)', '  before DONE', '  after CLOSED',
    'This cannot be accepted: DH-2 would finish or open again, or cannot be read by one of the releases.'].join('\n'));
  // The stage alone decides that, also where a receipt cannot be shown.
  const derived = (stage, more) => {
    const open = { task: [], code: [{ receipt: 'elsewhere', finding: 'S1' }], owed: [] };
    const d = { id: 'DH-1', stage, claim: null, inputs: {}, gates: [], open, ...more };
    return deriveFacts({ deriveTask: () => d }, { tasks: new Map([['DH-1', {}]]), ask: {} }, root, false);
  };
  // Every range is named before its diff, also those a reader diffs in a group after its first question about a patch.
  const [base, main, tip, fork] = ['a', 'b', 'c', 'd'].map(c => c.repeat(40)), log = [];
  let expected;
  const ask = {
    expect: list => { expected = list; }, mergeBase: () => fork,
    patchId: (...range) => { expected(); log.push(['diff', range]); },
  };
  const grouping = { deriveTask: (m) => {
    m.ask.expect(() => [{ reviewedHead: tip, range: { base, head: main } }, { range: { base, head: tip } }]);
    m.ask.patchId(base, tip);
    return { id: 'DH-1', stage: 'VERIFY', claim: null, inputs: {}, gates: [], open: { task: [], code: [], owed: [] } };
  } };
  deriveFacts(grouping, { tasks: new Map([['DH-1', {}]]), ask }, root, false, ranges => log.push(['before', ranges]));
  assert.deepEqual(log, [['before', [[base, tip]]], ['before', [[base, main], [fork, tip], [base, tip]]], ['diff', [base, tip]]]);
  const reasons = (a, b) => compareTasks(root, derived(a), derived(b), patches).gaps.map(g => g.reason);
  assert.deepEqual(reasons('CLOSED', 'DONE'), []);
  assert.deepEqual(reasons('DONE', 'VERIFY'), ['incompatible reader evidence']);
  // A dotted task somebody claimed is compared like any other.
  const claimed = (stage) => deriveFacts({ deriveTask: () => ({ id: 'DH-3.1', stage, claim: { actor: { id: 'codex:w1' }, receipt: 'receipts/DH-3.1/20260102T030405000Z-claim-1.json' },
    inputs: {}, gates: [], open: { task: [], code: [], owed: [] } }) }, { tasks: new Map([['DH-3.1', {}]]), ask: {} }, root, false);
  const dotted = compareTasks(root, claimed('IMPLEMENTING'), claimed('REVIEW'), null);
  assert.deepEqual([dotted.gaps, dotted.changes.map(c => [c.id, c.after.stage, c.after.claim.holder])], [[], [['DH-3.1', 'REVIEW', 'codex:w1']]]);
  // An older reader says that a task is paused but not since when: unknown, and no change while both sides say paused.
  const at = '2026-01-02T03:04:05.000Z';
  const paused = (since, stage = 'VERIFY') => derived(stage, { open: { task: [], code: [], owed: [] }, condition: 'PAUSED', ...(since && { paused: { at: since } }) });
  assert.deepEqual(compareTasks(root, paused(null), paused(at), null), { changes: [], gaps: [] });
  const [moved] = compareTasks(root, paused(null, 'REVIEW'), paused(at), null).changes;
  assert.deepEqual([moved.before.pause, moved.after.pause], ['unknown', at]);
  const resumed = derived('VERIFY', { open: { task: [], code: [], owed: [] } });
  assert.equal(compareTasks(root, paused(null), resumed, null).changes.length, 1, 'a resumed task did change');
});

test('a preview refuses a finished task only for more than a dependency, and then names what settles the wait (DH-3136)', async () => {
  // One release's reader over a small table: a task waits for the dependencies in deps that have not landed, beside
  // other reasons of its own (more), and has the stage of its row without them.
  const facts = (rows) => deriveFacts({ deriveTask(model, id, { memo }) {
    if (memo.has(id)) return memo.get(id);
    const { stage, deps = [], more = [], reasons, kids } = rows[id];
    const waits = deps.map((dep) => [dep, this.deriveTask(model, dep, { memo }).stage]).filter(([, s]) => s !== 'DONE').map(([dep, s]) => 'dependency ' + dep + ' is ' + s);
    const why = reasons ?? (waits.length ? [...waits, ...more] : more);
    const d = { id, stage: why.length || (reasons && deps.length) ? 'READY' : stage, claim: null, inputs: {}, open: { task: [], code: [], owed: [] },
      gates: why.length ? [{ into: 'IMPLEMENTING', ok: false, reasons: why }] : [], ...(kids && { children: kids.map((kid) => ({ id: kid, stage: this.deriveTask(model, kid, { memo }).stage })) }) };
    if (kids) Object.assign(d, { stage: !more.length && d.children.every((c) => c.stage === 'DONE') ? 'DONE' : 'READY', gates: [] });
    memo.set(id, d);
    return d;
  } }, { tasks: new Map(Object.keys(rows).map((id) => [id, {}])), ask: {} }, root, false);
  const says = (before, after) => {
    const { changes, gaps } = compareTasks(root, facts(before), facts(after), null);
    assert.deepEqual(gaps, []);
    return formatImpact({ status: 'changes', changes, gaps }).split('\n').filter((l) => /accept|waits for/.test(l));
  };
  const usual = [/^hb upgrade stops on a changed stage\. .*--accept <fingerprint>/], done = { stage: 'DONE' };
  const settle = (id, dep, stage) => new RegExp('^' + id + ' waits for ' + dep + ', which is ' + stage + '\\. Settle that under the active release: hb task override ' + id + ' --dependency ' + dep + ' --reason "<why>" --as <name>$');
  const never = (ids) => new RegExp('^This cannot be accepted: ' + ids + ' would finish or open again');
  const [sent, closed] = [{ stage: 'REFINING' }, { stage: 'CLOSED' }], on = (...deps) => ({ stage: 'DONE', deps });
  for (const [name, before, after, lines] of [
    ['behind one sent back, and in a chain', { 'DH-1': sent, 'DH-2': on('DH-1'), 'DH-3': on('DH-2') }, { 'DH-1': sent, 'DH-2': done, 'DH-3': done }, usual],
    ['behind a closed one', { 'DH-1': closed, 'DH-2': on('DH-1') }, { 'DH-1': closed, 'DH-2': done }, usual],
    ['the parent of such a task', { 'DH-1': sent, 'DH-2': on('DH-1'), 'DH-3': { kids: ['DH-2'] } }, { 'DH-1': sent, 'DH-2': done, 'DH-3': { kids: ['DH-2'] } }, usual],
    ['a parent whose children had all finished', { 'DH-2': done, 'DH-3': { kids: ['DH-2'], more: ['held'] } }, { 'DH-2': done, 'DH-3': { kids: ['DH-2'] } }, [never('DH-3')]],
    ['another reason too', { 'DH-1': sent, 'DH-2': { ...on('DH-1'), more: ['no active claim'] } }, { 'DH-1': sent, 'DH-2': done }, [never('DH-2'), settle('DH-2', 'DH-1', 'REFINING')]],
    ['no acceptance once the wait ends', { 'DH-1': closed, 'DH-2': { stage: 'ACCEPTANCE', deps: ['DH-1'] } }, { 'DH-1': closed, 'DH-2': done }, [never('DH-2'), settle('DH-2', 'DH-1', 'CLOSED')]],
    ['a chain of which only the end is refused', { 'DH-1': sent, 'DH-2': on('DH-1'), 'DH-3': { ...on('DH-2'), more: ['no active claim'] } }, { 'DH-1': sent, 'DH-2': done, 'DH-3': done }, [never('DH-3'), settle('DH-2', 'DH-1', 'REFINING')]],
    ['no reasons at all', { 'DH-1': sent, 'DH-2': { ...on('DH-1'), reasons: [] } }, { 'DH-1': sent, 'DH-2': done }, [never('DH-2')]],
    ['a dependency without a card', { 'DH-2': { stage: 'DONE', reasons: ['dependency DH-9 does not exist'] } }, { 'DH-2': done }, [never('DH-2'),
      /^DH-2 waits for DH-9, which has no card any more\. Settle that under the active release: hb task override DH-2 --dependency DH-9 --reason "<why>" --as <name>$/]],
    ['no dependency', { 'DH-2': { stage: 'DONE', more: ['no active claim'] } }, { 'DH-2': done }, [never('DH-2')]],
    ['a finished task that would open again', { 'DH-1': sent, 'DH-2': done }, { 'DH-1': sent, 'DH-2': on('DH-1') }, [never('DH-2'), settle('DH-2', 'DH-1', 'REFINING')]],
  ]) {
    const got = says(before, after);
    assert.equal(got.length, lines.length, name + ': ' + got.join('\n'));
    lines.forEach((line, i) => assert.match(got[i], line, name));
  }
  // The upgrade itself also reads a dependency whose id has a dot.
  const { heldMoves } = await import('../src/upgrade-held.mjs');
  const waits = { stage: 'READY', gates: [{ into: 'IMPLEMENTING', ok: false, reasons: ['dependency DH-1.1 is REFINING'] }] };
  assert.deepEqual(heldMoves((id, finished) => (finished ? done : waits), () => done, [{ id: 'DH-2', active: 'READY', candidate: 'DONE' }]).get('DH-2'), { covered: true });
});

test('recursive evidence stays with the dependency or start hold target in either traversal order', () => {
  const { project: p } = fixtures.at('VERIFY');
  const { refs, commit } = ledgerInputs(p);
  const snap = readLedger(p, commit, null);
  const order = new Map(snap.order.map(([file, index, commit]) => [file, { index, commit }]));
  const [file, text] = taskFile('DH-2');
  const files = new Map(snap.files.map(([name, , content]) => [name, content]));
  files.set(...receiptFile('DH-2', 'migrated', 'claude:coord', 1, { legacyStage: 'READY', history: 'approved' }));
  files.set(...receiptFile('DH-1', 'recheck', 'claude:reviewer', 2, { subject: 'code', head: 'f'.repeat(40), findings: [] }, 'reviewer'));
  const missing = [['DH-1', 'VERIFY', 'history unavailable']];
  for (const [closed, hold, expected, ownRecheck] of [
    ['DH-2', false, missing], ['DH-1', false, []],
    ['DH-1', true, []], [null, true, missing],
    ['DH-1', true, [['DH-2', 'READY', 'history unavailable']], true],
  ]) {
    const snapshot = new Map(files);
    snapshot.set(file, hold ? text : text.replace('dependencies: []', 'dependencies: [DH-1]'));
    if (hold) snapshot.set(...receiptFile('DH-2', 'start-hold', 'claude:coord', 3, { reason: 'wait', until: 'DH-1' }));
    if (closed) snapshot.set(...receiptFile(closed, 'close', 'human:robert', 4, { kind: 'obsolete', reason: 'superseded' }, 'po'));
    if (ownRecheck) snapshot.set(...receiptFile('DH-2', 'recheck', 'claude:reviewer', 5, { subject: 'code', head: 'e'.repeat(40), findings: [] }, 'reviewer'));
    const model = state.buildModel(snapshot, order);
    assert.deepEqual(model.errors, []);
    model.refs = new Map(refs);
    if (ownRecheck) model.refs.set('refs/remotes/origin/hb/task/DH-2', refs.get('refs/remotes/origin/main'));
    for (const reverse of [false, true]) {
      if (reverse) model.tasks = new Map([...model.tasks].reverse());
      model.ask = state.asker(p);
      const tasks = deriveFacts(state, model, p, true);
      if (closed) assert.equal(tasks.get(closed).facts.stage, 'CLOSED');
      if (hold) {
        const { stage, startHold } = tasks.get('DH-2').facts;
        assert.equal(stage, 'READY');
        assert.equal(startHold?.until ?? null, closed ? null : 'DH-1');
      }
      const { gaps } = compareTasks(p, tasks, tasks, new Set());
      assert.deepEqual(gaps.map(g => [g.id, g.before.stage, g.reason]), expected, JSON.stringify({ closed, hold, reverse, ownRecheck }));
    }
  }
});

test('a candidate must have been activated on the first-parent line before import', async () => {
  const { project: p, reader } = await reviewed();
  const active = readActive(p);
  // This candidate's reader counts the findings no more but does not state its rule for code advice, so none is claimed for it.
  const silent = path.join(p, 'silent');
  fs.cpSync(shipped, silent, { recursive: true });
  for (const file of ['lib/state.mjs', 'commands/grooming.mjs']) {
    fs.writeFileSync(path.join(silent, file), fs.readFileSync(path.join(silent, file), 'utf8').replaceAll('codeAdvice', 'unstatedRule'));
  }
  manifest(p, '1.0.4', silent);
  const unstated = await buildRelease(p);
  install(p, unstated.dir);
  commitSetup(p);
  activate(p, active.release);
  commitSetup(p);
  const said = await previewUpgrade(p, { candidate: unstated.id });
  assert.deepEqual([said.status, said.active.id, said.changes?.[0].after.stage], ['changes', active.release, 'VERIFY'], said.reason);
  assert.deepEqual(said.changes[0].findings.map(f => f.change), Array(3).fill('no longer blocking'));
  assert.equal(said.candidate.sourceRevision, null, 'a reader from a local folder has no source commit');
  manifest(p, '1.0.1');
  await lockProject(p);

  const built = await buildRelease(p);
  install(p, built.dir);
  commitSetup(p);
  const args = ['--preview', '--json', '--candidate'];
  const historical = JSON.parse(cli(p, [...args, active.release]));
  assert.equal(historical.status, 'changes');
  assert.equal(historical.candidate.activation, git(p, 'rev-parse', 'HEAD~1'));
  assert.equal(historical.changes[0].direction, 'regress');
  assert.deepEqual(historical.changes[0].findings.map(f => f.change), Array(3).fill('newly blocking'));

  const sentinel = path.join(tmp(), marker);
  fs.appendFileSync(path.join(reader, 'lib/state.mjs'), `\nimport fsSentinel from 'node:fs'; fsSentinel.writeFileSync(${JSON.stringify(sentinel)}, 'imported');\n`);
  manifest(p, '1.0.2', reader);
  const edited = await buildRelease(p);
  install(p, edited.dir, { activateNow: false });
  const refused = () => {
    const r = JSON.parse(cli(p, [...args, edited.id], 1));
    assert.match(r.reason, /candidate.*activation/);
    assert.equal(r.active.id, built.id);
    assert.equal(r.candidate, null);
    assert.ok(!fs.existsSync(sentinel));
  };
  refused();
  assert.match(JSON.parse(cli(p, ['--preview', '--json'], 1)).reason, /pinned/);
  git(p, 'checkout', '-qb', 'side');
  activate(p, edited.id);
  commitSetup(p);
  assert.equal(hostRelease(p).release.id, edited.id);
  git(p, 'checkout', '-q', 'main');
  const merge = git(p, 'commit-tree', 'HEAD^{tree}', '-p', 'HEAD', '-p', 'side', '-m', 'unchanged integration tree');
  git(p, 'update-ref', 'refs/remotes/origin/main', merge);
  refused();

  // Only the checked-out branch's tracking ref contains the edited activation on its first-parent line.
  git(p, 'checkout', '-qb', 'topic');
  git(p, 'update-ref', 'refs/remotes/origin/topic', 'side');
  const ref = 'refs/remotes/origin/hb/backlog';
  const settings = JSON.parse(git(p, 'show', ref + ':hb.json'));
  delete settings.integration;
  const tips = importCommits(p, ref, [settings, { integration: null }, ['topic'], { integration: ['topic'] }, null]
    .map(value => ({ files: { 'hb.json': value && JSON.stringify(value) } })));
  for (const tip of tips) {
    git(p, 'update-ref', ref, tip);
    const r = await previewUpgrade(p, { candidate: edited.id });
    assert.equal(r.integration, tip === tips[0] ? merge : null);
    assert.equal(r.status, 'unavailable');
    assert.equal(r.active?.id ?? null, tip === tips[0] ? built.id : null);
    assert.equal(r.candidate, null);
    assert.ok(!fs.existsSync(sentinel));
  }
});

// DH-3084: a preview that cannot read the active release names the file and the step, and answers again once the step ran.
const activeReason = (p) => JSON.parse(cli(p, ['--preview', '--json'], 1)).reason.replace('active release or committed activation unavailable: ', '');
const previewWorks = (p) => assert.equal(JSON.parse(cli(p, ['--preview', '--json'])).active.id, readActive(p).release);
const runPrinted = (p, command) => {
  const r = spawnSync('sh', ['-c', command], { cwd: p, encoding: 'utf8', windowsHide: true });
  assert.equal(r.status, 0, `${command}\n${r.stderr}`);
};

test('a preview names the changed file of the active release and the step that puts it back', async () => {
  const { project: p } = await reviewed();
  const folder = `.harness/releases/${readActive(p).release}`, bin = `${folder}/bin/lib/state.mjs`, step = 'run hb doctor, which names the step that puts it back';
  const bytes = fs.readFileSync(path.join(p, bin));
  // Git does not hold this release folder: only the record of what was installed can tell which file changed.
  fs.appendFileSync(path.join(p, bin), '// edited\n');
  assert.equal(activeReason(p), `a file of the active release was changed: ${folder}, its copy of .harness/bin/lib/state.mjs; ${step}`);
  fs.writeFileSync(path.join(p, bin), bytes);
  git(p, 'add', '-f', folder);
  git(p, 'commit', '-qm', 'keep the release');
  git(p, 'push', '-q', 'origin', 'main');
  previewWorks(p);
  // hb doctor puts a file that is gone back by itself, and leaves a changed one to a person (DH-3189).
  for (const [damage, repair] of [[() => fs.appendFileSync(path.join(p, bin), '// edited\n'), /: run (git restore .+); then hb doctor again/], [() => fs.rmSync(path.join(p, bin)), null]]) {
    damage();
    assert.equal(activeReason(p), `a file of the active release was changed: ${bin}; ${step}`);
    const doctor = spawnSync(process.execPath, [path.join(root, 'bin/hb.mjs'), 'doctor', '--project', p], { cwd: p, encoding: 'utf8', env: { ...process.env, HB_HOME: tmp() }, windowsHide: true });
    if (repair) runPrinted(p, repair.exec(doctor.stdout)?.[1] ?? assert.fail(doctor.stdout + doctor.stderr));
    previewWorks(p);
  }
});

test('a preview names the activation that is not committed and the commit that saves it', async () => {
  const { project: p } = await reviewed();
  git(p, 'add', '-Af', '.harness', '.claude', '.agents', '.archon', 'harness.lock.json');
  git(p, 'commit', '-qm', 'keep the release');
  git(p, 'push', '-q', 'origin', 'main');
  previewWorks(p);
  writeJson(path.join(p, '.harness/active.json'), { ...readActive(p), previous: 'fixture-0.9.0' });
  const said = activeReason(p);
  assert.match(said, /^the activation of the active release is not committed: \.harness\/active\.json; run git add -f -- \.harness\/active\.json, then git commit -m "Save the Hornbook release", then git push origin main$/);
  runPrinted(p, said.split('; run ')[1].split(', then ').join(' && '));
  previewWorks(p);
  // A new release as hb upgrade leaves it: active, its files staged and none of them in a commit yet.
  manifest(p, '1.1.0');
  await lockProject(p);
  install(p, (await buildRelease(p)).dir);
  assert.equal(stageSetup(p).ok, true);
  const folder = `.harness/releases/${readActive(p).release}`;
  assert.match(git(p, 'diff', '--cached', '--name-only', '--', folder), /release\.json/);
  const staged = activeReason(p);
  assert.match(staged, /^the activation of the active release is not committed: \.harness\/active\.json; run git commit -m "Save the Hornbook release", then git push origin main$/);
  const bin = path.join(p, folder, 'bin/lib/state.mjs'), bytes = fs.readFileSync(bin);
  fs.appendFileSync(bin, '// edited\n');
  assert.match(activeReason(p), /^a file of the active release was changed: .*its copy of \.harness\/bin\/lib\/state\.mjs; /);
  fs.writeFileSync(bin, bytes);
  runPrinted(p, staged.split('; run ')[1].split(', then ').join(' && '));
  previewWorks(p);
});

test('a preview names the activation the integration branch lacks and the push that brings it there', async () => {
  const { project: p } = await reviewed();
  const before = git(p, 'rev-parse', 'HEAD~1');
  git(p, 'update-ref', 'refs/remotes/origin/main', before);
  assert.equal(activeReason(p), 'the activation of the active release is not pushed to origin/main: .harness/active.json; run git push origin main');
  runPrinted(p, 'git push -q origin main');
  previewWorks(p);
});

test('CLI refuses incompatible options and unsafe Git evidence without leaking private inputs or invoking helpers', async () => {
  const { project: p } = await reviewed();
  const args = ['--preview', '--json'];
  for (const options of [['--candidate', 'fixture-1.0.0'], [...args, '--no-activate'], [...args, '--bump', 'patch'], [...args, 'backlog']]) cli(p, options, 2);
  assert.equal(JSON.parse(cli(p, args, 1, path.join(p, marker))).status, 'unavailable');
  assert.match(cli(p, ['--preview'], 1, path.join(p, marker)), /unavailable/);
  const sentinel = path.join(tmp(), marker);
  const helper = 'echo attempted > "' + sentinel.replaceAll('\\', '/') + '"';
  git(p, 'config', 'remote.origin.promisor', 'true');
  git(p, 'config', 'remote.origin.uploadpack', helper);
  const object = git(p, 'rev-parse', 'origin/hb/backlog:hb.json');
  const file = path.join(p, '.git/objects', object.slice(0, 2), object.slice(2));
  fs.renameSync(file, file + '.absent');
  assert.equal(JSON.parse(cli(p, args, 1)).reason, declined + 'remote.origin.promisor');
  for (const name of ['GIT_DIR', 'GIT_EXTERNAL_DIFF']) assert.equal(JSON.parse(cli(p, args, 1, p, { [name]: helper })).reason, declined + name);
  assert.ok(!fs.existsSync(sentinel));
  git(p, 'config', '--unset', 'remote.origin.promisor');
  assert.equal((await previewUpgrade(p)).status, 'unavailable');
});

const converted = ['lib/cache.mjs', 'lib/state.mjs'], edited = 'lib/ledger.mjs', at = 'components/backlog/';
const plain = f => fs.readFileSync(path.join(shipped, f), 'utf8').replaceAll('\r\n', '\n');
const windows = f => plain(f).replaceAll('\n', '\r\n');
const edit = (base, f, text) => () => fs.writeFileSync(path.join(base, f), text);
const fresh = '; run the preview from a fresh checkout of hb at the commit that harness.lock.json pins';
const again = "; delete every folder under cache/git in hb's store whose name starts with the pinned commit, then run hb build --dry-run, which downloads it again";

// A copy of hb runs, so that its own files can differ from the pinned ones in `cached`.
async function hbCopy(cached) {
  const hb = path.join(tmp(), marker), own = path.join(hb, 'components/backlog');
  for (const part of ['bin', 'src', 'package.json', 'components/backlog', 'profiles']) {
    fs.cpSync(path.join(root, part), path.join(hb, part), { recursive: true, filter: f => part !== 'src' || fs.statSync(f).isDirectory() || f.endsWith('.mjs') });
  }
  const copy = await import(pathToFileURL(path.join(hb, 'src/upgrade-impact.mjs')).href);
  const { prospectiveReader } = await import(pathToFileURL(path.join(hb, 'src/upgrade-readers.mjs')).href);
  for (const base of [cached, own]) for (const f of [...converted, edited]) edit(base, f, plain(f))();
  return { hb, own, copy, prospectiveReader };
}

async function refused(copy, p, reason, name, folders) {
  const r = await copy.previewUpgrade(p);
  assert.deepEqual([r.status, r.reason, r.candidate, r.changes], ['unavailable', refusal + reason, null, null], name);
  const said = JSON.stringify(r) + copy.formatImpact(r);
  for (const secret of [marker, p, ...folders]) assert.ok(!said.includes(secret) && !said.includes(JSON.stringify(secret).slice(1, -1)), name);
}

test('the offline selection honors disabled components and the exact cached Git pin, and names what differs from it', async () => {
  const { project: p } = await reviewed();
  const file = path.join(p, 'harness.json'), lock = path.join(p, 'harness.lock.json');
  const manifest = JSON.parse(fs.readFileSync(file)), pins = JSON.parse(fs.readFileSync(lock));
  manifest.components.backlog.enabled = false;
  writeJson(file, manifest);
  assert.equal((await previewUpgrade(p)).reason, refusal + 'the project settings do not enable exactly one backlog component; enable only the one to preview');
  const commit = git(p, 'rev-parse', 'HEAD'), dir = snapshotDir(commit);
  const source = { type: 'git', repo: 'fixture/reader', path: 'reader', commit };
  manifest.components.other = { kind: 'backlog', source };
  pins.components.other = { kind: 'backlog', source, version: commit.slice(0, 12), commit, treeSha256: treeHash(shipped) };
  writeJson(file, manifest);
  assert.equal((await previewUpgrade(p)).reason, refusal + 'harness.lock.json does not pin the backlog component as the project settings name it; run hb update');
  writeJson(lock, pins);
  assert.equal((await previewUpgrade(p)).reason, refusal + "the pinned source is not in hb's cache: components/backlog; run hb build --dry-run, which downloads it");
  assert.ok(!fs.existsSync(dir));
  fs.cpSync(shipped, path.join(dir, 'reader'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.hb-complete'), '');
  const report = await previewUpgrade(p), cached = path.join(dir, 'reader');
  assert.equal(report.status, 'changes', report.reason);
  assert.equal(report.candidate.sourceRevision, commit);
  assert.equal(report.candidate.readerHash, pins.components.other.treeSha256);

  const { hb, own, copy, prospectiveReader } = await hbCopy(cached);
  const same = await copy.previewUpgrade(p);
  assert.equal(same.status, 'changes', same.reason);
  assert.deepEqual([same.changes, same.candidate.readerHash], [report.changes, report.candidate.readerHash]);
  for (const f of converted) fs.writeFileSync(path.join(own, f), windows(f));
  assert.deepEqual(await copy.previewUpgrade(p), same, 'Windows line endings in this hb change nothing');
  const copied = tmp();
  prospectiveReader(p, builderIdentity(), copied);
  // The tree hash reads both line endings as one, so only the bytes show which files were taken.
  for (const f of converted) assert.equal(fs.readFileSync(path.join(copied, 'bin', f), 'utf8'), plain(f));

  const mixed = plain(edited).replace('\n', '\r\n');
  // The two converted files stay converted, and come first in the list: the reason names the file that really differs.
  for (const [name, change, reason] of [
    ['a real edit', edit(own, edited, plain(edited) + '// ' + marker), 'the content of a file differs: ' + at + edited + fresh],
    ['an edit beside line endings', edit(own, edited, windows(edited) + '// ' + marker), 'the content of a file differs: ' + at + edited + fresh],
    ['a missing file', () => fs.unlinkSync(path.join(own, edited)), 'the lists of files differ: ' + at + edited + ' is missing from this hb' + fresh],
    ['an added file', edit(own, 'lib/added.mjs', marker), 'the lists of files differ: ' + at + 'lib/added.mjs is only in this hb' + fresh],
    ['a carriage return in the pinned file', () => { edit(cached, edited, mixed)(); edit(own, edited, windows(edited))(); }, 'the content of a file differs: ' + at + edited + fresh],
    ['a carriage return only in the pinned file', edit(cached, edited, mixed), 'the content of a file differs: ' + at + edited + fresh],
    ['an edit in the cache', edit(cached, edited, plain(edited) + '// ' + marker), "the pinned source in hb's cache does not match its pin: " + at + edited + again],
    ['another pin', () => writeJson(lock, { ...pins, components: { ...pins.components, other: { ...pins.components.other, treeSha256: sha256('') } } }),
      "the pinned source in hb's cache does not match its pin: components/backlog" + again],
    ['a local folder', () => {
      fs.cpSync(cached, path.join(p, 'own-reader'), { recursive: true });
      writeJson(file, { ...manifest, components: { ...manifest.components, other: local('backlog', 'own-reader') } });
    }, 'the content of a file differs: ' + at + converted[0] + "; take hb and the component's folder from the same commit"],
    ['a local folder that does not exist', () => writeJson(file, { ...manifest, components: { ...manifest.components, other: local('backlog', marker) } }),
      "the backlog component's folder cannot be read; correct its source.path in the project settings"],
  ]) {
    change();
    await refused(copy, p, reason, name, [path.dirname(hb), dir]);
    for (const base of [cached, own]) edit(base, edited, plain(edited))();
    fs.rmSync(path.join(own, 'lib/added.mjs'), { force: true });
    writeJson(lock, pins);
    writeJson(file, manifest);
  }
  assert.deepEqual(await copy.previewUpgrade(p), same);
  // Once installed, the release's own lock still names that commit.
  manifest.components.other.licenseDecision = 'this fixture is hb itself';
  writeJson(file, manifest);
  const pinned = await buildRelease(p);
  install(p, pinned.dir);
  commitSetup(p);
  const installed = await previewUpgrade(p);
  assert.deepEqual([installed.status, installed.active?.id, installed.active?.sourceRevision], ['agreement', pinned.id, commit], installed.reason);
  // The lock only names the source: one that cannot be read leaves that unknown and the comparison as it was.
  for (const broken of ['', 'null', '{"components":{"other":null}}']) {
    fs.writeFileSync(path.join(releasePath(p, pinned.id), RELEASE_LOCK), broken);
    const unknown = await previewUpgrade(p);
    assert.deepEqual([unknown.status, unknown.active?.sourceRevision], ['agreement', null], `${broken}: ${unknown.reason}`);
  }
});

test('a reader of a shared base from Git goes on with Windows line endings in this hb, and stops on any other difference', async () => {
  const { project: p } = await reviewed();
  const file = path.join(p, 'harness.json'), lock = path.join(p, 'harness.lock.json');
  const ref = 'git:fixture/base@0.12//profiles/default', commit = 'b'.repeat(40), dir = snapshotDir(commit);
  const cached = path.join(dir, 'components/backlog');
  fs.cpSync(shipped, cached, { recursive: true });
  writeJson(path.join(dir, 'profiles/default/harness.json'), { name: 'base', version: '0.12.0', components: { backlog: local('backlog', '../../components/backlog') } });
  fs.writeFileSync(path.join(dir, '.hb-complete'), '');
  const { hb, own, copy, prospectiveReader } = await hbCopy(cached);
  const manifest = JSON.parse(fs.readFileSync(file));
  delete manifest.components.backlog;
  writeJson(file, { ...manifest, extends: ref });
  writeJson(lock, { components: {}, bases: { [ref]: { version: '0.12.0', tag: 'v0.12.0', commit } } });
  await lockProject(p);
  const pins = JSON.parse(fs.readFileSync(lock)), pin = pins.components.backlog;
  const same = await copy.previewUpgrade(p);
  assert.deepEqual([same.status, same.candidate?.sourceRevision, same.candidate?.readerHash], ['changes', commit, pin.treeSha256], same.reason);

  for (const f of converted) edit(own, f, windows(f))();
  assert.deepEqual(await copy.previewUpgrade(p), same, 'Windows line endings in this hb change nothing');
  const copied = tmp();
  prospectiveReader(p, builderIdentity(), copied);
  for (const f of converted) assert.equal(fs.readFileSync(path.join(copied, 'bin', f), 'utf8'), plain(f));

  const locked = entry => () => writeJson(lock, { ...pins, components: { ...pins.components, backlog: entry } });
  const unlike = "the pinned source in hb's cache does not match its pin: components/backlog";
  const stale = 'harness.lock.json does not pin the backlog component as the project settings name it; run hb update';
  const wrong = locked({ ...pin, treeSha256: sha256('') });
  // This hb has Windows line endings in every row but the last, where its files equal the cached ones.
  for (const [name, change, reason] of [
    ['a real edit', edit(own, edited, windows(edited) + '// ' + marker), 'the content of a file differs: ' + at + edited + fresh],
    ['an edit in the cache', edit(cached, edited, plain(edited) + '// ' + marker), unlike + '/' + edited + again],
    ['another checksum in the lock file', wrong, unlike + again],
    ['a lock file of the time when the project named its own folder', locked({ ...pin, source: { type: 'local', path: 'own-reader' } }), stale],
    ['no component in the lock file', locked(undefined), stale],
    ['another checksum beside equal files', () => { for (const f of converted) edit(own, f, plain(f))(); wrong(); }, unlike + again],
  ]) {
    change();
    await refused(copy, p, reason, name, [path.dirname(hb), dir]);
    for (const base of [cached, own]) edit(base, edited, plain(edited))();
    writeJson(lock, pins);
  }
  // A base can also name the folder of the running hb. That is no copy in the cache, so another version of hb is no damage.
  writeJson(path.join(dir, 'profiles/default/harness.json'), { name: 'base', version: '0.12.0', components: { backlog: local('backlog', own) } });
  locked({ ...pin, source: { type: 'local', path: own }, treeSha256: sha256('') })();
  assert.deepEqual(await copy.previewUpgrade(p), same);
});
