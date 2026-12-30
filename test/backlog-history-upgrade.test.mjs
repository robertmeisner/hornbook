// DH-811: the activation check (src/upgrade.mjs) gives a reader that exports a point reader that reader, and a reader that
// does not the snapshot lookup it was written for, and still refuses a pair that derives a different stage.
import assert from 'node:assert/strict';
import cp, { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { readActive, releasePath } from '../src/project.mjs';
import { checkLedger, upgrade } from '../src/upgrade.mjs';
import { commonDir } from '../components/backlog/lib/cache.mjs';
import { treeHash, writeFile, writeJson } from '../src/util.mjs';
import { advance, makeReady, refine, task, tmp } from './backlog-helpers.mjs';
import { syncBuiltins } from './runtime-fakes.cjs';

const repoRoot = path.resolve(import.meta.dirname, '..');
const components = (c) => path.join(repoRoot, 'components', c);
const git = (cwd, ...a) => execFileSync('git', a, { cwd, encoding: 'utf8', stdio: 'pipe', windowsHide: true }).trim();
const validate = () => ({ ok: true, results: [] });
const APPOINTEE = 'codex:appointed';

function project() {
  const root = tmp();
  git(root, 'init', '-q', '--bare', '-b', 'main', path.join(root, 'remote.git'));
  git(root, 'clone', '-q', path.join(root, 'remote.git'), 'p');
  const p = path.join(root, 'p');
  git(p, 'config', 'user.name', 't');
  git(p, 'config', 'user.email', 't@t');
  writeFile(path.join(p, 'AGENTS.md'), 'user agents\n');
  git(p, 'add', '-A');
  git(p, 'commit', '-qm', 'user');
  git(p, 'push', '-q', 'origin', 'main');
  writeJson(path.join(p, 'harness.json'), {
    name: 'fixture', version: '1.0.0', agents: ['claude', 'codex'], archon: { provider: 'codex', model: 'm', effort: 'low', workflowSkills: [] }, checks: { ok: 'node -e 0' },
    components: { core: { kind: 'plugin', source: { type: 'local', path: components('core') } }, policy: { kind: 'policy', source: { type: 'local', path: components('policy') } },
      backlog: { kind: 'backlog', source: { type: 'local', path: components('backlog') } } },
  });
  return p;
}

// Copies the backlog component (or the reader folder `from`) to dir and changes the files `edits` names.
function copyReader(dir, edits = {}, from = components('backlog')) {
  fs.cpSync(from, dir, { recursive: true });
  for (const [name, change] of Object.entries(edits)) fs.writeFileSync(path.join(dir, name), change(fs.readFileSync(path.join(dir, name), 'utf8')));
  return dir;
}
// The edits with which a reader also appends the commit of every readLedger call to `log`.
const logged = (log, edits = {}) => ({ ...edits,
  'lib/ledger.mjs': (s) => `${(edits['lib/ledger.mjs'] ?? String)(s).replace('export function readLedger(', 'function readLedgerOnce(')}\nexport function readLedger(repo, commit, cache) { fs.appendFileSync(${JSON.stringify(log)}, \`\${commit}\\n\`); return readLedgerOnce(repo, commit, cache); }\n` });
// A reader the project declares lies in the project: a local component stays inside its manifest's layer.
const reader = (p, edits) => copyReader(fs.mkdtempSync(path.join(p, 'reader-')), edits);
// A candidate release as the check reads it: its bin folder. Each has a folder of its own, because Node keeps an imported
// module by its path.
function candidate(edits, from) {
  const dir = tmp();
  copyReader(path.join(dir, 'bin'), edits, from);
  return dir;
}
// The check hb upgrade makes before it activates a candidate; it throws the refusal.
const check = (p, dir) => checkLedger(p, readActive(p), dir);
const use = (p, dir) => {
  const manifest = JSON.parse(fs.readFileSync(path.join(p, 'harness.json'), 'utf8'));
  manifest.components.backlog.source.path = dir;
  writeJson(path.join(p, 'harness.json'), manifest);
};
const calls = (log) => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n').filter(Boolean) : []);

test('a reader with a point reader gets it and builds no past snapshot; an older reader gets the snapshot lookup; a pair that differs is refused', async () => {
  const p = project();
  const [activeLog, candidateLog] = [path.join(tmp(), 'active.log'), path.join(tmp(), 'candidate.log')];
  use(p, reader(p, logged(activeLog)));
  const first = await upgrade(p, { validate });
  assert.equal(first.activated, true);
  // A ledger in which the appointee's adjudication needs the owner at an old commit.
  task(p, ['init', '--prefix', 'DH'], { as: 'claude:coord' });
  task(p, ['new', 'A task'], { as: 'claude:coord' });
  refine(p, 'DH-1', 'human:robert', { owner: 'human:robert' });
  task(p, ['delegate', '*', '--role', 'owner', '--delegate', APPOINTEE, '--channel', 'chat: delegated'], { as: 'human:robert' });
  task(p, ['appoint-coordinator', '*', '--delegate', APPOINTEE, '--channel', 'chat: appointed'], { as: APPOINTEE });
  const file = path.join(tmp(), 'g.json');
  fs.writeFileSync(file, JSON.stringify({ findings: [{ id: 'F1', severity: 'blocker', text: 'tighten' }] }));
  task(p, ['record', 'DH-1', 'grill', '--file', file], { as: 'claude:reviewer' });
  const receipt = task(p, ['history', '--task', 'DH-1', '--json']).history.find((r) => r.type === 'grill').receipt;
  fs.writeFileSync(file, JSON.stringify({ subject: 'task', dispositions: [{ receipt, finding: 'F1', disposition: 'accepted' }] }));
  task(p, ['record', 'DH-1', 'adjudication', '--file', file], { as: APPOINTEE });
  const stage = task(p, ['status', 'DH-1', '--json']).stage;
  fs.rmSync(activeLog, { force: true });
  // Candidate: no point reader, so it is given the snapshot lookup; the pair agrees.
  const older = { 'lib/ledger.mjs': swap('export function pointReader(', 'function pointReader(') };
  await check(p, candidate(logged(candidateLog, older)));
  assert.deepEqual(calls(activeLog), [], 'the active reader has a point reader and builds no snapshot');
  assert.ok(calls(candidateLog).length > 0, 'the older reader reads past commits as snapshots');
  assert.equal(task(p, ['status', 'DH-1', '--json']).stage, stage);
  // The same pair with a candidate that derives another stage for DH-1 is refused.
  const differs = { ...older, 'lib/state.mjs': (s) => `${swap('export function deriveTask(', 'function originalDeriveTask(')(s)}\nexport function deriveTask(...args) { return { ...originalDeriveTask(...args), stage: 'DONE' }; }\n` };
  await assert.rejects(check(p, candidate(logged(candidateLog, differs))), /backlog task DH-1: active stage \w+, candidate stage DONE/);
});

// DH-1986: when both releases hold the same bin/lib files, the check reads the list and builds the model once and derives
// no stage; one changed byte in one lib file brings back the full comparison with both readers.
const logDerive = (log) => (s) => `import { appendFileSync as logDerive } from 'node:fs';\n${s.replace('export function deriveTask(', 'function deriveTaskOnce(')}
export function deriveTask(model, id, ...rest) { logDerive(${JSON.stringify(log)}, \`\${import.meta.url} \${id}\\n\`); return deriveTaskOnce(model, id, ...rest); }\n`;
const touchPolicy = (p, line) => {
  const manifest = JSON.parse(fs.readFileSync(path.join(p, 'harness.json'), 'utf8'));
  manifest.policy = { append: [...(manifest.policy?.append ?? []), line] };
  writeJson(path.join(p, 'harness.json'), manifest);
};

test('a candidate with the same reader files derives no stage; one changed byte makes both readers derive every task', async () => {
  const p = project();
  const derived = path.join(tmp(), 'derive.log');
  const dir = reader(p, { 'lib/state.mjs': logDerive(derived) });
  use(p, dir);
  assert.equal((await upgrade(p, { validate })).activated, true);
  task(p, ['init', '--prefix', 'DH'], { as: 'claude:coord' });
  task(p, ['new', 'A task'], { as: 'claude:coord' });
  task(p, ['new', 'Another task'], { as: 'claude:coord' });
  const coord = { as: 'claude:coord' };
  task(p, ['new', 'Two findings'], coord);
  task(p, ['new', 'Unchanged'], coord);
  for (const id of ['DH-2', 'DH-3']) refine(p, id, coord.as);
  task(p, ['groom-hold', 'DH-2', '--reason', 'wait'], coord);
  const file = path.join(tmp(), 'grill.json');
  writeJson(file, { findings: ['F1', 'F2'].map(id => ({ id, severity: 'blocker', text: 'fix' })) });
  task(p, ['record', 'DH-3', 'grill', '--file', file], { as: 'claude:reviewer' });
  const receipt = task(p, ['history', '--task', 'DH-3', '--json']).history.find(r => r.type === 'grill').receipt;
  fs.rmSync(derived, { force: true });
  await check(p, candidate({}, dir));
  assert.deepEqual(calls(derived), [], 'the same reader files derive no stage');
  // One changed byte in one lib file: both readers derive every task.
  await check(p, candidate({ 'lib/names.mjs': touched }, dir));
  const byReader = new Map();
  for (const [url, id] of calls(derived).map((line) => line.split(' '))) byReader.set(url, new Set([...(byReader.get(url) ?? []), id]));
  assert.equal(byReader.size, 2, 'both readers derive');
  for (const ids of byReader.values()) assert.deepEqual([...ids].sort(), ['DH-1', 'DH-2', 'DH-3', 'DH-4']);

  const changed = candidate({ 'lib/state.mjs': swap('return deriveTaskOnce(model, id, ...rest);', `
    const d = deriveTaskOnce(model, id, ...rest);
    if (id === 'DH-1') d.stage = 'READY';
    if (id === 'DH-2') delete d.groomHold;
    if (id === 'DH-3') d.open.task = d.open.task.filter(f => f.finding !== 'F2');
    return d;`) }, dir);
  await assert.rejects(check(p, changed), /backlog task DH-1: active stage \w+, candidate stage READY/);
  let changes;
  await assert.doesNotReject(async () => { ({ changes } = await checkLedger(p, readActive(p), changed, { preview: true })); });
  assert.deepEqual(changes.map(c => c.id), ['DH-1', 'DH-2', 'DH-3']);
  assert.equal(changes[0].direction, 'advance');
  assert.ok(changes[1].before.groomHold);
  assert.equal(changes[1].after.groomHold, null);
  for (const { before, after } of changes.slice(1)) assert.deepEqual([before.stage, after.stage], ['REFINING', 'REFINING']);
  assert.deepEqual(changes[2].findings, [{ ref: receipt + '#F2', change: 'no longer blocking' }]);
  const { formatChanges } = await import('../src/upgrade-impact.mjs');
  const text = formatChanges(changes);
  assert.match(text, /DH-1 .* -> READY/);
  assert.match(text, /DH-2 REFINING -> REFINING.*\n  before .*groom hold claude:coord/);
  assert.ok(text.includes(receipt + '#F2'));
  assert.doesNotMatch(text, /#F1|DH-4/);
});

test('a task list that cannot be read stops a candidate with the same reader files and leaves the files as they were', async () => {
  const { readActive } = await import('../src/project.mjs');
  const { lockPath, manifestPath, statePath } = await import('../src/names.mjs');
  const p = project();
  use(p, reader(p, logged(path.join(tmp(), 'ledger.log'))));
  const first = await upgrade(p, { validate });
  task(p, ['init', '--prefix', 'DH'], { as: 'claude:coord' });
  task(p, ['new', 'A task'], { as: 'claude:coord' });
  // A task file no reader can parse, written to the ledger and published.
  const env = { ...process.env, GIT_INDEX_FILE: path.join(tmp(), 'index') };
  const plumb = (args, input) => execFileSync('git', args, { cwd: p, encoding: 'utf8', env, input, windowsHide: true }).trim();
  plumb(['read-tree', 'refs/heads/hb/backlog']);
  plumb(['update-index', '--add', '--cacheinfo', `100644,${plumb(['hash-object', '-w', '--stdin'], 'not a task\n')},tasks/broken.md`]);
  git(p, 'update-ref', 'refs/heads/hb/backlog', plumb(['commit-tree', plumb(['write-tree']), '-p', 'refs/heads/hb/backlog', '-m', 'broken task']));
  git(p, 'push', '-q', 'origin', 'hb/backlog');
  touchPolicy(p, 'A changed policy.');
  const files = [manifestPath(p), lockPath(p), statePath(p, 'active.json')];
  const before = files.map((f) => fs.readFileSync(f));
  await assert.rejects(upgrade(p, { validate }), /backlog reader: tasks\/broken\.md: /);
  assert.equal(readActive(p).release, first.release);
  assert.deepEqual(files.map((f) => fs.readFileSync(f)), before);
});

// DH-2004: the comparison gives the active reader the answers kept on disk, and the candidate too while its code that asks
// git (asker in lib/state.mjs, lib/patch-id.mjs) is the active one's; a candidate that changes that code asks git itself.
// Each costly project is built once, and every case gets a copy at a path of its own.
const built = new Map();
async function copyOf(build) {
  if (!built.has(build)) built.set(build, await build());
  const p = path.join(tmp(), 'p');
  fs.cpSync(built.get(build), p, { recursive: true, preserveTimestamps: true });
  return p;
}
// A project whose DH-1 is DONE and whose answers a status read has just kept.
const finished = () => copyOf(finishedProject);
async function finishedProject() {
  const p = project();
  use(p, reader(p, logged(path.join(tmp(), 'ledger.log'))));
  assert.equal((await upgrade(p, { validate })).activated, true);
  task(p, ['init', '--prefix', 'DH'], { as: 'claude:coord' });
  task(p, ['new', 'A task'], { as: 'claude:coord' });
  refine(p, 'DH-1', 'claude:coord');
  makeReady(p, 'DH-1');
  task(p, ['claim', 'DH-1'], { as: 'codex:w1' });
  advance(p, 'DH-1', 'DONE');
  assert.equal(task(p, ['status', 'DH-1', '--json']).stage, 'DONE');
  return p;
}
// A source edit that fails when its text is not there, so a candidate never silently equals the active reader.
const swap = (from, to) => (s) => { assert.ok(s.includes(from), `missing: ${from}`); return s.replace(from, to); };
// The git processes of `kinds` started in p while fn runs.
async function gitAsks(p, fn, kinds = ['patch-id', 'merge-base']) {
  const asked = [];
  const original = cp.spawnSync;
  cp.spawnSync = function spawnSync(command, args, options) {
    if (command === 'git' && options?.cwd === p && kinds.includes(args?.[0])) asked.push(args.join(' '));
    return original.call(this, command, args, options);
  };
  syncBuiltins();
  try { return { result: await fn(), asked }; } finally { cp.spawnSync = original; syncBuiltins(); }
}

test('a candidate that changes another function of lib/state.mjs starts no patch-id or merge-base for a kept answer', async () => {
  const p = await finished();
  const { asked } = await gitAsks(p, () => check(p, candidate({ 'lib/state.mjs': swap('  const s = hb ?? {};\n', '  const s = hb || {};\n') })));
  assert.deepEqual(asked, [], 'every patch-id and merge-base answer is kept');
  assert.equal(task(p, ['status', 'DH-1', '--json']).stage, 'DONE');
});

const refused = /backlog task DH-1: active stage DONE, candidate stage (?!DONE)\w+/;

test('a candidate whose asker answers wrong is refused although the right answers are kept', async () => {
  const p = await finished();
  await assert.rejects(check(p, candidate({ 'lib/state.mjs': swap('return { value: res.ok, keep: res.status', 'return { value: !res.ok, keep: res.status') })), refused);
});

test('a candidate whose lib/patch-id.mjs answers wrong is refused although the right answers are kept', async () => {
  const p = await finished();
  await assert.rejects(check(p, candidate({ 'lib/patch-id.mjs': swap("value: res.stdout.split(' ')[0] || 'empty'", 'value: b') })), refused);
});

// DH-2630: each reader takes the owner and version answers kept by the same deciding code, and the list comes from the
// kept copy. The claim of DH-1 ended only through a release by an appointee, whose power rests on who owned DH-1 then.
async function releasedProject() {
  const p = project();
  assert.equal((await upgrade(p, { validate })).activated, true);
  task(p, ['init', '--prefix', 'DH'], { as: 'claude:coord' });
  task(p, ['new', 'A task'], { as: 'claude:coord' });
  refine(p, 'DH-1', 'claude:coord');
  makeReady(p, 'DH-1');
  task(p, ['delegate', '*', '--role', 'owner', '--delegate', APPOINTEE, '--channel', 'chat: delegated'], { as: 'human:robert' });
  task(p, ['appoint-coordinator', '*', '--delegate', APPOINTEE, '--channel', 'chat: appointed'], { as: APPOINTEE });
  task(p, ['claim', 'DH-1'], { as: 'codex:w1' });
  task(p, ['release', 'DH-1', '--reason', 'hand back'], { as: APPOINTEE });
  assert.equal(task(p, ['status', 'DH-1', '--json']).stage, 'REFINING');
  return p;
}
// A copy of it after that status read kept the list and the answers.
const lent = () => copyOf(releasedProject);
const kept = (p) => path.join(commonDir(p), 'hb');
const keptFiles = (p) => fs.readdirSync(kept(p), { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => path.join(e.parentPath, e.name)).sort();
const answerFiles = (p) => keptFiles(p).filter((f) => path.basename(f) === 'answers.json');
// The task-list reads and the owner and version reads (ledger.mjs, readWhole and pointReader) that fn starts in p.
async function reads(p, fn) {
  const seen = { list: 0, owners: 0 };
  const original = cp.spawnSync;
  cp.spawnSync = function spawnSync(command, args, options) {
    if (command === 'git' && options?.cwd === p) {
      if (args?.[0] === 'ls-tree' && args.includes('-r')) seen.list++;
      if (args?.[0] === 'cat-file' && String(options.input ?? '').includes('^{commit}')) seen.owners++;
    }
    return original.call(this, command, args, options);
  };
  syncBuiltins();
  try { return { result: await fn(), seen }; } finally { cp.spawnSync = original; syncBuiltins(); }
}
const touched = (s) => `${s}\n`;

test('both readers take the kept owner answers and the kept list, and the check writes none of them', async () => {
  const p = await lent();
  const state = () => keptFiles(p).map((f) => [f, fs.statSync(f).mtimeMs, fs.readFileSync(f, 'base64')]);
  const before = state();
  const { seen } = await reads(p, () => check(p, candidate({ 'lib/names.mjs': touched })));
  assert.deepEqual(seen, { list: 0, owners: 0 });
  assert.deepEqual(state(), before);
});

test('a candidate whose deciding code reads another owner is refused although the right owner is kept', async () => {
  const p = await lent();
  assert.ok(answerFiles(p).some((f) => Object.keys(JSON.parse(fs.readFileSync(f, 'utf8'))).some((k) => k.startsWith('o:'))), 'an owner answer is kept');
  await assert.rejects(check(p, candidate({ 'lib/state.mjs': swap("res.task ? ownerOf({ defaults }, res.task) : ''", "''") })), /backlog task DH-1: active stage REFINING, candidate stage IMPLEMENTING/);
});

test('a list kept by other list code than this hb has is not used; the list is read from git', async () => {
  const p = await lent();
  // The active release gets another ledger reader, and the kept folder becomes that release's own.
  const bin = path.join(releasePath(p, readActive(p).release), 'bin');
  const folder = (hash) => path.join(kept(p), 'cache', hash);
  const before = folder(treeHash(bin));
  fs.appendFileSync(path.join(bin, 'lib/ledger.mjs'), '\n');
  fs.renameSync(before, folder(treeHash(bin)));
  const { seen } = await reads(p, () => check(p, candidate({ 'lib/names.mjs': touched })));
  assert.equal(seen.list, 1);
});

test('a missing and a damaged store give the same verdict, read from git', async () => {
  for (const [name, spoil] of [
    ['missing', (p) => fs.rmSync(kept(p), { recursive: true })],
    ['damaged', (p) => { for (const f of keptFiles(p)) fs.writeFileSync(f, 'damaged'); }],
  ]) {
    const p = await lent();
    spoil(p);
    const { seen } = await reads(p, () => check(p, candidate({ 'lib/names.mjs': touched })));
    assert.deepEqual(seen, { list: 1, owners: 2 }, name);
  }
});

// DH-2852: a small task's delivered diff is the costly answer of a list read. The candidate takes it while the code that
// decided it (the read mark: ledger.mjs and fast-lane.mjs) is the same.
async function smallProject() {
  const p = project();
  assert.equal((await upgrade(p, { validate })).activated, true);
  // The activated files go to main first: on a task branch they would make the diff no small task's.
  git(p, 'add', '-A');
  git(p, 'commit', '-qm', 'activate');
  git(p, 'push', '-q', 'origin', 'main');
  const coord = { as: 'claude:coord' }, owner = { as: 'human:robert' };
  task(p, ['init', '--prefix', 'DH'], coord);
  task(p, ['new', 'A task'], coord);
  refine(p, 'DH-1', 'claude:coord');
  task(p, ['set', 'fastLane', '{"enabled":true}'], owner);
  task(p, ['fast-lane', 'DH-1', '--attest', 'observable'], coord);
  task(p, ['ready', 'DH-1', '--channel', 'approved'], owner);
  task(p, ['claim', 'DH-1'], { as: 'codex:w1' });
  advance(p, 'DH-1', 'VERIFY');
  const { digest } = task(p, ['fast-lane-diff', 'DH-1', '--json']);
  task(p, ['fast-lane-diff', 'DH-1', '--attest', 'eligible', '--digest', digest], coord);
  advance(p, 'DH-1', 'DONE');
  assert.equal(task(p, ['list', '--json']).tasks.find((t) => t.id === 'DH-1').stage, 'DONE');
  assert.equal(task(p, ['status', 'DH-1', '--json']).fastLane.digest, digest);
  return p;
}

// DH-3124: the check compares what the gates decide, and the delivered diff only shows, so its reader never asks for it.
test('a candidate asks no diff of a delivered small task again, with the same diff code or with other diff code', async () => {
  const p = await smallProject();
  for (const file of ['names.mjs', 'fast-lane.mjs']) {
    const { asked } = await gitAsks(p, () => check(p, candidate({ [`lib/${file}`]: touched })), ['diff']);
    assert.deepEqual(asked, [], `no diff asked with another lib/${file}`);
  }
});
