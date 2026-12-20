// DH-1674: maintain-guard keeps a maintenance proposal only when the proofs of its kind pass, with its tier from the kind.
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { startTimeOf } from './started-pid.mjs';
import { guard, PATH_PROOFS, slug } from '../components/workflows/.shared/maintain-guard.mjs';

const SCRIPT = path.resolve(import.meta.dirname, '../components/workflows/.shared/maintain-guard.mjs');
const PROC = fs.existsSync('/proc/self/stat');
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe', windowsHide: true }).trim();
const write = (file, text = 'x\n') => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); return file; };
// Sets the modification time of p and everything under it to hours ago.
function age(p, hours) {
  const t = new Date(Date.now() - hours * 3600000);
  const st = fs.lstatSync(p);
  if (st.isDirectory()) for (const n of fs.readdirSync(p)) age(path.join(p, n), hours);
  if (!st.isSymbolicLink()) fs.utimesSync(p, t, t);
}
// Starts an idle Node process in cwd and ends it when test t ends: a test-level hook runs before the suite's leak check.
function startIn(t, cwd) {
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1e9)'], { cwd, stdio: 'ignore', windowsHide: true });
  t.after(() => end(child));
  return new Promise((resolve, reject) => { child.once('spawn', () => resolve(child)); child.once('error', reject); });
}
const end = (child) => new Promise((resolve) => {
  if (child.exitCode !== null || child.signalCode !== null) return resolve();
  child.once('exit', resolve);
  child.kill('SIGKILL');
});

// Inspect just the fixture process. On macOS model its cwd without relying on Linux procfs.
function processTree(root, pid, cwd) {
  const folder = fs.mkdtempSync(path.join(root, 'proc-'));
  const dir = path.join(folder, String(pid));
  if (PROC && pid === process.pid) fs.symlinkSync(`/proc/${pid}`, dir);
  else {
    fs.mkdirSync(path.join(dir, 'fd'), { recursive: true });
    // Snapshot the live child's cwd without importing its changing descriptor table.
    if (PROC) cwd = fs.readlinkSync(`/proc/${pid}/cwd`);
    fs.symlinkSync(cwd, path.join(dir, 'cwd'));
  }
  return folder;
}

const tempKeys = ['TMPDIR', 'TEMP', 'TMP'];
const savedTemp = tempKeys.map((key) => [key, process.env[key]]);
after(() => {
  for (const [key, previous] of savedTemp) {
    if (previous === undefined) delete process.env[key];
    else process.env[key] = previous;
  }
});

let fx;
before(async () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(TEST_TMP, 'guard-')));
  // Claude Code session temp folders sit under the system temp folder, which this file points into the fixture.
  const tmp = path.join(root, 'tmp');
  fs.mkdirSync(tmp);
  for (const key of tempKeys) process.env[key] = tmp;
  const procFolder = processTree(root, process.pid, root);
  const remote = path.join(root, 'remote.git');
  git(root, 'init', '-q', '--bare', '-b', 'main', remote);
  const project = path.join(root, 'p');
  git(root, 'clone', '-q', remote, project);
  git(project, 'config', 'user.email', 't@example.com');
  git(project, 'config', 'user.name', 'T');
  write(path.join(project, '.gitignore'), 'build/\n');
  write(path.join(project, 'src/a.txt'));
  git(project, 'add', '-A');
  git(project, 'commit', '-qm', 'one');
  git(project, 'push', '-q', 'origin', 'main');
  const wt = path.join(root, 'wt');
  git(project, 'worktree', 'add', '-q', '-b', 'side', wt);
  write(path.join(wt, 'side.txt'));
  git(wt, 'add', '-A');
  git(wt, 'commit', '-qm', 'side');
  const archon = path.join(root, 'archon-ws');
  const claude = path.join(tmp, `claude-${process.getuid?.() ?? 0}`);
  const p = {
    old: write(path.join(project, 'build/old/f.txt')),
    recent: write(path.join(project, 'build/recent/f.txt')),
    keep: write(path.join(project, 'build/kept/.hb-keep'), ''),
    keepAbove: write(path.join(project, 'build/shelf/.hb-keep'), ''),
    busy: write(path.join(project, 'build/busy/f.txt')),
    gitTemp: write(path.join(project, '.git/objects/pack/tmp_pack_abc')),
    untracked: write(path.join(project, 'src/new.txt')),
    outside: write(path.join(root, 'outside/f.txt')),
    session: write(path.join(claude, slug(project), 'f.txt')),
    otherSession: write(path.join(claude, slug(path.join(root, 'other')), 'f.txt')),
    archonRun: write(path.join(archon, 'artifacts/runs/r1/log.txt')),
  };
  write(path.join(project, 'build/shelf/inner/f.txt'));
  // Checkouts nested below a target: one with an untracked file in a folder outside any checkout, one with a commit
  // on no remote-tracking branch in a folder the project ignores.
  const dirty = path.join(archon, 'worktrees/x');
  git(root, 'init', '-q', dirty);
  write(path.join(dirty, 'precious.txt'));
  const unpushed = path.join(project, 'build/nest/y');
  git(root, 'init', '-q', unpushed);
  write(path.join(unpushed, 'a.txt'));
  git(unpushed, 'add', '-A');
  git(unpushed, '-c', 'user.email=t@example.com', '-c', 'user.name=T', 'commit', '-qm', 'local');
  age(root, 48);
  age(p.recent, 1);
  age(p.gitTemp, 2);
  fx = { root, procFolder, project, wt, archon, p, dir: (f) => path.dirname(f) };
});

// Runs the guard over drafts with a fresh artifacts folder; returns its result and the folder.
function run(proposals, evidence = {}, options = { procFolder: fx.procFolder }) {
  const artifacts = fs.mkdtempSync(path.join(fx.root, 'artifacts-'));
  fs.writeFileSync(path.join(artifacts, 'draft-proposals.json'), JSON.stringify({ proposals }));
  fs.writeFileSync(path.join(artifacts, 'evidence.json'), JSON.stringify({ roots: { project: fx.project, archonWorkspace: fx.archon }, ...evidence }));
  return { ...guard(artifacts, options), artifacts };
}
const pathDraft = (target, kind = 'checkTemp') => ({ kind, target, apply: `rm -rf ${target}`, reason: 'old' });
const dropOf = (result, target) => result.dropped.find((d) => d.target === target);
const keptOf = (result, target) => result.kept.find((k) => k.target === target);

test('missing process data or an unreadable process means the folder is in use', async (t) => {
  const target = fx.dir(fx.p.busy);
  const child = await startIn(t, target);
  const procFolder = path.join(fx.root, 'missing-proc');
  const unavailable = run([{ kind: 'process', target: child.pid, apply: 'stop' }],
    { processes: { unavailable: 'no /proc' } }, { procFolder });
  assert.equal(dropOf(unavailable, child.pid).reason, 'running');
  const refusal = () => {
    const result = run([pathDraft(target)], {}, { procFolder });
    assert.deepEqual(result.kept, []);
    const drop = dropOf(result, target);
    assert.equal(drop.reason, 'idle');
    return drop.detail;
  };
  assert.match(refusal(), /in use.*missing-proc/);
  fs.mkdirSync(path.join(procFolder, String(child.pid)), { recursive: true });
  assert.match(refusal(), new RegExp(`in use.*${child.pid}`));
});

test('activity and protection: a recent file, a .hb-keep and a live working folder each stop a proposal', async (t) => {
  const child = await startIn(t, fx.dir(fx.p.busy));
  const procFolder = processTree(fx.root, child.pid, fx.dir(fx.p.busy));
  // The cwd proof must be independent of descriptors that disappear during Node startup.
  assert.deepEqual(fs.readdirSync(path.join(procFolder, String(child.pid), 'fd')), []);
  const rows = [
    { name: 'a file modified one hour ago', target: fx.dir(fx.p.recent), reason: 'quiet' },
    { name: 'a .hb-keep inside', target: fx.dir(fx.p.keep), reason: 'unprotected' },
    { name: 'a .hb-keep in a parent', target: path.join(fx.dir(fx.p.keepAbove), 'inner'), reason: 'unprotected' },
    { name: 'a live process working inside', target: fx.dir(fx.p.busy), reason: 'idle' },
    { name: 'a path that does not exist', target: path.join(fx.project, 'build/none'), reason: 'gone' },
  ];
  const result = run(rows.map((r) => pathDraft(r.target)), {}, { procFolder });
  for (const r of rows) assert.equal(dropOf(result, r.target)?.reason, r.reason, `${r.name}: ${JSON.stringify(result.dropped)}`);
  const busy = fx.dir(fx.p.busy);
  assert.equal(dropOf(result, busy).detail, `process ${child.pid} holds ${busy}`);
  assert.deepEqual(result.kept, []);
});

test('git-safe: an untracked file and a worktree commit on no remote-tracking branch stop a proposal', () => {
  const nested = [path.join(fx.archon, 'worktrees'), path.join(fx.project, 'build/nest')];
  const result = run([pathDraft(fx.dir(fx.p.untracked)), pathDraft(fx.wt, 'worktrees'), ...nested.map((t) => pathDraft(t, 'worktrees'))]);
  // A folder that holds a checkout is judged by that checkout too, inside a checkout's ignored folder or outside any.
  assert.equal(dropOf(result, nested[0])?.detail,
    `checkout ${path.join(nested[0], 'x')} inside: 1 untracked or changed file(s), first: ?? precious.txt`);
  const detail = dropOf(result, nested[1])?.detail;
  assert.ok(detail?.startsWith(`checkout ${path.join(nested[1], 'y')} inside: `), detail);
  assert.match(detail, /no remote-tracking branch/);
  for (const t of nested) assert.equal(dropOf(result, t).reason, 'git-safe');
  const untracked = dropOf(result, fx.dir(fx.p.untracked));
  assert.equal(untracked?.reason, 'git-safe', JSON.stringify(result.dropped));
  assert.match(untracked.detail, /new\.txt/);
  const wt = dropOf(result, fx.wt);
  assert.equal(wt?.reason, 'git-safe', JSON.stringify(result.dropped));
  assert.match(wt.detail, /no remote-tracking branch/);
});

test('attribution and keep: a folder outside every root is dropped, one that passes all five is kept with each proof', () => {
  const tmp = path.join(fx.root, 'tmp');
  assert.equal(os.tmpdir(), tmp);
  for (const key of tempKeys) assert.equal(process.env[key], tmp, key);
  const kept = [fx.dir(fx.p.old), fx.dir(fx.p.session), fx.dir(fx.p.archonRun)];
  const result = run([pathDraft(fx.dir(fx.p.outside)), pathDraft(fx.dir(fx.p.otherSession), 'agentTemp'),
    pathDraft(fx.project), ...kept.map((t) => pathDraft(t)), pathDraft(fx.p.gitTemp, 'gitTemp')]);
  assert.equal(dropOf(result, fx.dir(fx.p.outside))?.reason, 'attribution');
  assert.equal(dropOf(result, fx.dir(fx.p.otherSession))?.reason, 'attribution');
  assert.equal(dropOf(result, fx.project)?.reason, 'attribution', 'the project folder itself is never a leftover');
  for (const target of kept) {
    const k = keptOf(result, target);
    assert.ok(k, `${target} kept: ${JSON.stringify(result.dropped)}`);
    assert.deepEqual(Object.keys(k.proofs), PATH_PROOFS);
    assert.ok(Object.values(k.proofs).every((p) => p.ok && p.detail));
    assert.equal(k.bytes, 2);
    assert.equal(k.tier, 'regenerable');
    assert.equal(k.apply, `rm -rf ${target}`);
  }
  // A git temp file is quiet after one hour, where any other file needs a day.
  assert.equal(keptOf(result, fx.p.gitTemp)?.tier, 'lossless', JSON.stringify(result.dropped));
});

test('processes: kept as judgment while the pid runs with its start time, gone once it ended', { skip: !PROC && 'macOS lacks Linux /proc start times' }, async (t) => {
  const sleeper = await startIn(t, fx.root);
  const pid = sleeper.pid;
  const evidence = { processes: [{ pid, startTime: startTimeOf(pid) }, { pid: 1, startTime: '-1' }] };
  const draft = [{ kind: 'process', target: pid, apply: `kill ${pid}`, reason: 'left to init' },
    { kind: 'process', target: 1, apply: 'kill 1' }];
  const live = run(draft, evidence, { procFolder: '/proc' });
  const k = keptOf(live, pid);
  assert.equal(k?.tier, 'judgment', JSON.stringify(live.dropped));
  assert.equal(k.batch, false);
  assert.equal(k.proofs.running.ok, true);
  assert.equal(dropOf(live, 1)?.reason, 'gone', 'a start time that differs is a reused pid');
  await end(sleeper);
  assert.equal(dropOf(run(draft, evidence, { procFolder: '/proc' }), pid)?.reason, 'gone');
});

test('tier and check: the kind sets the tier and batch, and check names a kept entry with no apply command', () => {
  const draft = [
    { kind: 'claim', target: 'DH-7', apply: 'hb task release DH-7', reason: 'stale', tier: 'lossless', batch: true },
    { kind: 'overlap', target: 'DH-8+DH-9', apply: 'hb task show DH-8 DH-9' },
    { kind: 'optimisation', target: 'O1', apply: 'hb task optimise archive O1' },
    { kind: 'releases', target: fx.dir(fx.p.old), apply: 'rm -rf old', tier: 'judgment', batch: false },
  ];
  const result = run(draft, { claims: [{ id: 'DH-7' }], overlaps: [{ tasks: ['DH-8', 'DH-9'] }], optimisation: [] });
  assert.deepEqual(keptOf(result, 'DH-7'), { kind: 'claim', tier: 'judgment', batch: false, target: 'DH-7', apply: 'hb task release DH-7',
    reason: 'stale', proofs: { listed: { ok: true, detail: 'DH-7 is in evidence.json claims' } } });
  assert.equal(keptOf(result, 'DH-8+DH-9')?.tier, 'judgment');
  assert.equal(dropOf(result, 'O1')?.reason, 'gone');
  assert.deepEqual([keptOf(result, fx.dir(fx.p.old))?.tier, keptOf(result, fx.dir(fx.p.old))?.batch], ['regenerable', true]);

  const check = () => spawnSync(process.execPath, [SCRIPT, 'check', result.artifacts], { encoding: 'utf8', windowsHide: true });
  const good = check();
  assert.equal(good.status, 0, good.stderr);
  const file = path.join(result.artifacts, 'proposals.json');
  const doc = JSON.parse(fs.readFileSync(file, 'utf8'));
  delete doc.kept[0].apply;
  doc.kept[1].batch = true;
  fs.writeFileSync(file, JSON.stringify(doc));
  const bad = check();
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /kept\[0\] \(DH-7\): missing apply/);
  assert.match(bad.stderr, /kept\[1\] \(DH-8\+DH-9\): batch is true on a judgment entry/);
});

// DH-1677: in the workflow the guard reads evidence.json as maintain-evidence.mjs writes it, with the project and the
// Archon workspace at its top level and no roots, from a run worktree that is not the project.
test('evidence.json in the shape maintain-evidence writes names the project and the Archon workspace', () => {
  const target = fx.dir(fx.p.archonRun);
  const result = run([pathDraft(target, 'runRecords')], { roots: undefined, evidence: 'hornbook-maintain', project: fx.project, workspace: fx.archon });
  assert.equal(keptOf(result, target)?.tier, 'judgment', JSON.stringify(result.dropped));
});
