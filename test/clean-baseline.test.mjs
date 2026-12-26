// hb clean lists and removes the baseline checkouts ended runs left in the temporary folder, keeps one a run may
// still use, and hb deliver shows what is left before it admits a new run (DH-688).
import { after, test } from 'node:test';
import { registeredPaths } from './clean-paths.mjs';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { git, makeProject } from './backlog-helpers.mjs';
import { removeFolder } from './remove-folder.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { cleanPlan, cleanRemove, formatClean, leftovers } from '../src/clean.mjs';
import { deliver } from '../src/deliver.mjs';
import { placeStandIn } from './stand-in-binary.mjs';

const EXE = path.basename(process.execPath);
const GATE = path.resolve(import.meta.dirname, '../components/workflows/.shared/gate.mjs');
const HOME = path.join(TEST_TMP, 'home');
const RUNS = path.join(TEST_TMP, 'runs.json');
const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
// Folders named as an older release named them stand under the system temporary folder, where the gate makes its own.
const TEMP = fs.mkdtempSync(path.join(os.tmpdir(), 'hb-clean-baseline-test-'));
const made = [TEMP];
after(() => { for (const dir of made) removeFolder(dir); });

// The fake Archon: a link to node under tools/archon that prints the run list of this test.
fs.mkdirSync(path.join(HOME, '.dev-harness/tools/archon/test'), { recursive: true });
placeStandIn(path.join(HOME, '.dev-harness/tools/archon/test', EXE));
const SHIM = path.join(TEST_TMP, 'archon-shim.cjs');
fs.writeFileSync(SHIM, `if (/[\\\\/]tools[\\\\/]archon[\\\\/]/.test(process.execPath)) { process.stdout.write(require('fs').readFileSync(${JSON.stringify(RUNS)}, 'utf8')); process.exit(0); }\n`);
Object.assign(process.env, { HB_HOME: HOME, NODE_OPTIONS: `--require="${SHIM.replaceAll('\\', '/')}"` });
delete process.env.HB_READONLY;

const { project } = makeProject();
fs.mkdirSync(path.join(project, '.harness/releases/test'), { recursive: true });
fs.writeFileSync(path.join(project, '.harness/active.json'), JSON.stringify({ release: 'test' }));
fs.writeFileSync(path.join(project, '.harness/releases/test/release.json'), JSON.stringify({ id: 'test', tools: { archon: { version: 'test', bin: { [`${process.platform}-${process.arch}`]: EXE } } } }));
const setRuns = (runs) => fs.writeFileSync(RUNS, JSON.stringify({ runs, total: runs.length, scopeFallback: false }));
function physical(dir) {
  try { return fs.realpathSync.native(dir); } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    // The missing checkout still has a registered parent directory.
    return path.join(fs.realpathSync.native(path.dirname(dir)), path.basename(dir));
  }
}
const registered = () => registeredPaths(project).map(physical);

// The baseline checkout the gate itself makes for the groom run `run`, left behind as a cancelled groom or a restart
// of the machine leaves it: the real baseline check is started and killed once its check runs in the checkout. The
// check waits for a file, so nothing here depends on how long a step takes.
async function leftByGate(run) {
  const shared = path.join(project, '.archon/workflows/hornbook/.shared');
  const art = path.join(TEST_TMP, 'artifacts/runs', run);
  const [started, release] = ['started', 'release'].map((name) => path.join(TEST_TMP, `${name}-${run}`));
  const wait = `const fs = require('fs'); fs.writeFileSync(${JSON.stringify(started)}, process.env.HB_HOME); const end = Date.now() + 60000;
    (function poll() { if (fs.existsSync(${JSON.stringify(release)}) || Date.now() > end) process.exit(0); setTimeout(poll, 50); })();`;
  for (const [file, value] of [[path.join(shared, 'checks.json'), { wait: [process.execPath, '-e', wait] }], [path.join(shared, 'check-limit.json'), { seconds: 120 }],
    [path.join(art, 'task.json'), { id: 'T-1', meta: { baseline: 'main' } }], [path.join(art, 'provenance.json'), { release: 'test' }], [path.join(art, 'run-input.json'), []]]) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(value));
  }
  const before = new Set(registered());
  const gate = spawn(process.execPath, [GATE, 'groom-baseline', art], { cwd: project, env: { ...process.env, HB_HOME: path.join(TEST_TMP, run), WORKFLOW_ID: run }, stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
  let stderr = '', exited = false;
  gate.stderr.on('data', (d) => { stderr += d; });
  const exit = new Promise((resolve) => gate.once('close', () => { exited = true; resolve(); }));
  for (const end = Date.now() + 60000; !fs.existsSync(started) && !exited && Date.now() < end;) await new Promise((resolve) => setTimeout(resolve, 50));
  if (!exited) gate.kill('SIGKILL');
  await exit;
  fs.writeFileSync(release, '');
  const checkout = registered().find((p) => !before.has(p));
  if (checkout) made.push(path.dirname(checkout));
  assert.ok(fs.existsSync(started) && checkout, `the gate did not reach its baseline check: ${stderr}`);
  assert.equal(fs.readFileSync(started, 'utf8'), path.join(TEST_TMP, run), 'each interrupted gate needs its own slot home');
  return checkout;
}

// A checkout in a folder an older release made: <prefix><six characters>, which names no run.
function olderCheckout(name, root = TEMP) {
  git(project, 'worktree', 'add', '-q', '--detach', path.join(root, name, 'checkout'), 'main');
  return physical(path.join(root, name, 'checkout'));
}
const baselines = (items, labels) => Object.fromEntries(items.filter((i) => i.kind === 'baseline-checkout').map((i) => [labels.get(physical(i.path)) ?? i.path, i.reason]));

test('hb clean removes the baseline checkouts of ended runs and keeps every one a run may still use', async () => {
  const ended = await leftByGate(id(1));
  const going = await leftByGate(id(3));
  const unlisted = await leftByGate(id(9));
  const dirty = await leftByGate(id(6));
  // The gate names the folder after its run, under the system temporary folder.
  assert.match(path.basename(path.dirname(ended)), new RegExp(`^hb-groom-baseline-${id(1)}-[A-Za-z0-9]{6}$`));
  // A check left a file in this one: hb clean removes nothing by force.
  fs.writeFileSync(path.join(dirty, 'check-output.txt'), 'left by a check\n');
  const old = olderCheckout('hb-groom-baseline-old001');
  const task = olderCheckout('hb-baseline-task01');
  const gone = olderCheckout('hb-groom-baseline-gone02');
  fs.rmSync(gone, { recursive: true });
  // Not hb's: a detached checkout under another name, and one with hb's name outside the temporary folder.
  const foreign = olderCheckout('someone-else');
  const outside = [os.tmpdir(), fs.realpathSync(os.tmpdir())].some((tmp) => TEST_TMP.startsWith(tmp + path.sep)) ? [] : [olderCheckout('hb-groom-baseline-away03', path.join(TEST_TMP, 'elsewhere'))];
  const labels = new Map(Object.entries({ ended, going, unlisted, dirty, old, task, gone }).map(([label, dir]) => [dir, label]));
  setRuns([
    { id: id(1), workflow_name: 'hornbook-groom', status: 'completed' }, { id: id(6), workflow_name: 'hornbook-groom', status: 'cancelled' },
    { id: id(3), workflow_name: 'hornbook-groom', status: 'running' }, { id: id(4), workflow_name: 'hornbook-task', status: 'failed' },
  ]);

  const plan = cleanPlan(project);
  const removable = baselines(plan.remove, labels);
  assert.deepEqual(Object.keys(removable).sort(), ['ended', 'gone', 'task']);
  assert.match(removable.ended, /^baseline checkout of a run that ended; [\d.]+ MB$/);
  assert.equal(removable.gone, 'baseline checkout of a run that ended; its folder is gone');
  assert.deepEqual(baselines(plan.keep, labels), {
    going: `run ${id(3)} is running`,
    unlisted: `run ${id(9)} made it, and Archon does not list that run for this project`,
    old: `it records no run, and hornbook-groom run ${id(3)} is running`,
    dirty: 'has uncommitted changes',
  });
  assert.ok(![...plan.remove, ...plan.keep].some((i) => [foreign, ...outside].includes(physical(i.path))), 'a checkout hb did not make in the temporary folder is not listed');
  assert.match(formatClean(plan), /^total: remove 0 worktrees \(0\.0 MB\), 0 branches, 0 origin branches, 3 baseline checkouts \([\d.]+ MB\); keep 4 items$/m);
  assert.equal(registered().length, 9 + outside.length, 'the listing removes nothing');

  const listedEnded = plan.remove.find((i) => physical(i.path) === ended).path;
  const lines = [];
  const result = cleanRemove(project, { print: (line) => lines.push(line) });
  assert.deepEqual(result.failed, []);
  assert.deepEqual(result.removed.map((i) => i.kind), ['baseline-checkout', 'baseline-checkout', 'baseline-checkout']);
  assert.ok(lines.includes(`removed baseline-checkout ${listedEnded}`), lines.join('\n'));
  // The checkouts and their registrations are gone; the kept ones are whole.
  for (const dir of [ended, task, gone]) assert.ok(!fs.existsSync(dir), dir);
  assert.deepEqual(registered().slice(1).sort(), [going, unlisted, old, dirty, foreign, ...outside].sort());
  assert.ok(fs.existsSync(path.join(dirty, 'check-output.txt')));

  // Once no groom runs, the checkout that names no run goes too; one whose run Archon does not list never does.
  setRuns([{ id: id(3), workflow_name: 'hornbook-groom', status: 'failed' }, { id: id(6), workflow_name: 'hornbook-groom', status: 'cancelled' }]);
  assert.deepEqual(cleanRemove(project).removed.map((i) => labels.get(physical(i.path))).sort(), ['going', 'old']);
  assert.deepEqual(registered().slice(1).sort(), [unlisted, dirty, foreign, ...outside].sort());
});

test('a baseline checkout that a run started to use after the listing is not removed', async () => {
  const dir = await leftByGate(id(5));
  setRuns([{ id: id(5), workflow_name: 'hornbook-groom', status: 'completed' }]);
  const result = cleanRemove(project, { beforeRemove: () => setRuns([{ id: id(5), workflow_name: 'hornbook-groom', status: 'running' }]) });
  assert.deepEqual(result.failed.map((i) => `${i.kind}: ${i.reason}`), [`baseline-checkout: run ${id(5)} is running`]);
  assert.ok(fs.existsSync(dir));
});

test('the leftovers of ended runs are counted, and hb deliver shows them before it admits a new run', async () => {
  git(project, 'branch', 'hb/hornbook-groom-17001', 'main');
  git(project, 'branch', 'hb/task/DH-1', 'main');
  const left = leftovers(project);
  assert.deepEqual(left, { worktrees: registered().length - 1, baselineCheckouts: 3, runBranches: 1 });

  const said = [];
  const deps = {
    task: (_p, args) => (args[0] === 'show' ? { ledger: 'l', version: 'v', meta: { coordinator: 'codex:worker', po: 'human:po', owner: 'human:owner' }, sections: {} }
      : args[0] === 'history' ? { ledger: 'l', history: [] }
        : { ledger: 'l', version: 'v', stage: 'IMPLEMENTING', claim: { actor: { id: 'codex:worker' } }, open: { task: [], code: [] }, children: [] }),
    runs: () => ({ runs: [], total: 0 }), readJournals: () => [], deliveryRuns: () => [], recordAdmission: () => {}, sayAdmission: (entry) => said.push(entry),
    launch: async () => ({ verdict: 'blocked' }), now: () => '2026-01-01T00:00:00.000Z',
  };
  // Without an admission the refusal carries the counts, so the coordinator sees them when deciding.
  const refused = await deliver(project, 'DH-1', 'codex:worker', deps);
  assert.equal(refused.outcome, 'blocked');
  assert.deepEqual(refused.leftovers, left);
  await deliver(project, 'DH-1', 'codex:worker', { ...deps, admission: 'three builds allowed; one runs' });
  assert.deepEqual(said.map((entry) => entry.leftovers), [left]);
  // A count that cannot be read blocks nothing and is left out.
  const unread = await deliver(project, 'DH-1', 'codex:worker', { ...deps, countLeftovers: () => { throw new Error('git worktree list failed'); } });
  assert.equal(unread.outcome, 'blocked');
  assert.ok(!('leftovers' in unread));
});
