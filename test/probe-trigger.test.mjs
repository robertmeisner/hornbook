// DH-106: the probes nobody asks for. An upgrade whose lock names a different Archon version re-checks the Archon
// findings once; a Jev answer naming a new model runs the other Jev probe once; and hb doctor shows the last attempt
// per service with a weekly DeepSeek reminder, from the local history only. All offline: stub Archon and stub launcher.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { removeFolder } from './remove-folder.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { doctor, printDoctor } from '../src/doctor.mjs';
import { statePath } from '../src/names.mjs';
import { walk } from '../src/util.mjs';
import {
  PROBES, appendHistory, createContext, probeAfterUpgrade, probeReminder, readHistory, runProbes,
} from '../src/probe.mjs';

const repoRoot = path.resolve(import.meta.dirname, '..');
const fixtureDir = path.join(repoRoot, 'test/fixtures/probe');
const jevStub = path.join(repoRoot, 'test/fixtures/jev/stub.mjs');
const archonStub = path.join(fixtureDir, 'archon/stub.mjs');
const project = (name) => fs.mkdtempSync(path.join(TEST_TMP, `probe-${name}-`));
const NOW = '2026-11-13T07:00:00.000Z';
const fixedNow = () => new Date(NOW);
const probeOf = (id) => PROBES.find((p) => p.id === id);
const line = (over = {}) => ({
  time: '2026-11-01T00:00:00.000Z', probe: 'probe', service: 'archon', version: '0.13.2', result: 'unchanged',
  detail: '1 check(s) unchanged', requests: 0, ...over,
});
const lock = (dir, version) => fs.writeFileSync(path.join(dir, 'harness.lock.json'), `${JSON.stringify({ components: { archon: { version } } })}\n`);
const archonEnv = () => ({ ...process.env, HB_TEST_ARCHON: archonStub, HB_PROBE_ROOT: path.join(TEST_TMP, 'probe-trigger-root') });

// --- upgrade trigger -------------------------------------------------------------------------------

test('an upgrade that activated or found its release current re-checks Archon when the lock names another version', async () => {
  const dir = project('upgrade-runs');
  lock(dir, '9.9.9');
  const results = await probeAfterUpgrade(dir, { env: archonEnv(), now: fixedNow });
  assert.deepEqual(results.map((r) => r.record.probe).sort(), PROBES.filter((p) => p.service === 'archon').map((p) => p.id).sort());
  for (const result of results) {
    assert.equal(result.record.result, 'unchanged', result.record.detail);
    assert.equal(result.record.service, 'archon');
  }
  assert.equal(readHistory(dir).length, 4, 'one line per Archon probe, once');
});

test('the installed package carries the files the checks need', () => {
  const r = spawnSync('npm', ['pack', '--dry-run', '--json', '--ignore-scripts'], { cwd: repoRoot, encoding: 'utf8', windowsHide: true, shell: process.platform === 'win32', maxBuffer: 1 << 26 });
  assert.equal(r.status, 0, r.stderr);
  const packed = new Set(JSON.parse(r.stdout)[0].files.map((f) => f.path));
  const needed = walk(fixtureDir).map((f) => `test/fixtures/probe/${f}`);
  assert.ok(needed.length > 5);
  assert.deepEqual(needed.filter((f) => !packed.has(f)), []);
});

test('one line says what the Archon checks do before the first result, and no line comes when none runs', async () => {
  const dir = project('upgrade-line');
  lock(dir, '9.9.9');
  const seen = [];
  const print = (text) => seen.push({ text, results: readHistory(dir).length });
  await probeAfterUpgrade(dir, { env: archonEnv(), now: fixedNow, print });
  assert.equal(seen.length, 1, JSON.stringify(seen));
  assert.equal(seen[0].results, 0, 'the line stands before the first result');
  for (const part of [/Archon 9\.9\.9/, /a minute/, /already active/]) assert.match(seen[0].text, part);
  await probeAfterUpgrade(dir, { env: archonEnv(), now: fixedNow, print, noProbe: true });
  appendHistory(dir, line({ version: '9.9.9' }));
  await probeAfterUpgrade(dir, { env: archonEnv(), now: fixedNow, print });
  assert.equal(seen.length, 1, 'nothing ran, so nothing is announced');
});

// Archon 0.20.2 keeps a run's workflow files in read-only folders, and nothing in such a folder can be deleted.
test('a folder without write permission that a check left is writable for its owner afterwards, and a link is not followed', { skip: process.platform === 'win32' }, async (t) => {
  const outside = project('outside');
  const locking = path.join(project('locking'), 'archon.mjs');
  fs.writeFileSync(locking, `import fs from 'node:fs';
import path from 'node:path';
const store = path.join(process.env.ARCHON_HOME, 'store/inner');
if (!fs.existsSync(store)) {
  fs.mkdirSync(store, { recursive: true });
  fs.symlinkSync(${JSON.stringify(outside)}, path.join(store, 'link'));
  fs.chmodSync(store, 0o555);
  fs.chmodSync(path.dirname(store), 0o555);
}
if (process.env.LOCKING_FAILS) process.exit(7);
await import(${JSON.stringify(pathToFileURL(archonStub).href)});
`);
  fs.chmodSync(outside, 0o555);
  t.after(() => fs.chmodSync(outside, 0o755));
  for (const [name, fails] of [['passed', ''], ['failed', '1']]) {
    const dir = project(`locked-${name}`);
    const runDir = path.join(TEST_TMP, `locked-root-${name}`, 'run');
    const ctx = createContext(dir, { env: { ...process.env, HB_TEST_ARCHON: locking, LOCKING_FAILS: fails }, probeRoot: path.dirname(runDir), runDir, now: fixedNow, print: () => {} });
    const [result] = await runProbes([probeOf('archon-default-assistant')], ctx);
    assert.equal(result.record.result === 'unchanged', !fails, result.record.detail);
    const store = path.join(runDir, 'archon-default-assistant/home/store');
    for (const folder of [store, path.join(store, 'inner')]) assert.equal(fs.statSync(folder).mode & 0o700, 0o700, `${name}: ${folder}`);
    assert.equal(fs.statSync(outside).mode & 0o777, 0o555, 'the folder behind the link stays as it is');
    removeFolder(runDir);
  }
});

test('an up-to-date upgrade retries the Archon probes while the lock version is unprobed', async () => {
  const dir = project('upgrade-unprobed');
  lock(dir, '9.9.9');
  appendHistory(dir, line({ probe: 'archon-default-assistant', result: 'error', version: '9.9.9', detail: 'error: archon did not start' }));
  const results = await probeAfterUpgrade(dir, { env: archonEnv(), now: fixedNow });
  assert.equal(results.length, 4, 'a failed attempt is not an observation, so the probes run again');
  assert.equal(readHistory(dir).length, 5);
});

test('the Archon probes are skipped when the lock version was already observed, or --no-probe is passed', async () => {
  const dir = project('upgrade-skip');
  lock(dir, '0.13.2');
  appendHistory(dir, line({ service: 'archon', version: '0.13.2' }));
  assert.deepEqual(await probeAfterUpgrade(dir, { env: archonEnv(), now: fixedNow }), []);
  assert.equal(readHistory(dir).length, 1, 'nothing ran');
  const unprobed = project('upgrade-noprobe');
  lock(unprobed, '9.9.9');
  assert.deepEqual(await probeAfterUpgrade(unprobed, { env: archonEnv(), now: fixedNow, noProbe: true }), []);
  assert.deepEqual(readHistory(unprobed), []);
  const noLock = project('upgrade-nolock');
  assert.deepEqual(await probeAfterUpgrade(noLock, { env: archonEnv(), now: fixedNow }), []);
  fs.writeFileSync(path.join(noLock, 'harness.lock.json'), '{}\n');
  assert.deepEqual(await probeAfterUpgrade(noLock, { env: archonEnv(), now: fixedNow }), []);
});

test('--no-activate and a failed validation never reach the Archon probes, even when the release is current', async () => {
  const dir = project('upgrade-no-activate');
  lock(dir, '9.9.9');
  const nothing = await probeAfterUpgrade(dir, { env: archonEnv(), now: fixedNow, result: { upToDate: true }, noActivate: true });
  assert.deepEqual(nothing, []);
  assert.deepEqual(readHistory(dir), [], '--no-activate skips the probes of an up-to-date upgrade');
  const failed = project('upgrade-failed');
  lock(failed, '9.9.9');
  const notActivated = await probeAfterUpgrade(failed, { env: archonEnv(), now: fixedNow, result: { activated: false, failed: [{ ok: false }] } });
  assert.deepEqual(notActivated, []);
  assert.deepEqual(readHistory(failed), [], 'a failed validation activates nothing and probes nothing');
});

test('a probe error after an upgrade is printed and leaves the upgrade successful', async () => {
  const dir = project('upgrade-error');
  lock(dir, '9.9.9');
  const lines = [];
  const context = { project: dir, now: () => { throw new Error('the clock broke'); }, print: (l) => lines.push(l) };
  const results = await probeAfterUpgrade(dir, { context, print: (l) => lines.push(l) });
  assert.deepEqual(results, [], 'the trigger never throws');
  assert.match(lines.join('\n'), /probe: the Archon probes did not run after the upgrade: the clock broke/);
});

// --- Jev model trigger -----------------------------------------------------------------------------

const jevEnv = (over = {}) => ({
  ...process.env, HB_JEV_LAUNCHER: jevStub, HB_PROBE_ROOT: path.join(TEST_TMP, 'probe-trigger-jev'), ...over,
});

function triggerAnswer(dir, model = 'jev-1.16.0') {
  const answer = JSON.parse(fs.readFileSync(path.join(fixtureDir, 'jev-adjudication-answer.json'), 'utf8'));
  const file = path.join(dir, 'answer.json');
  fs.writeFileSync(file, JSON.stringify({ ...answer, model }));
  return file;
}

test('only a named version change triggers the other probe on mismatch', async () => {
  for (const model of ['jev-1.14.0', null]) {
    const dir = project(`jev-mismatch-${model}`);
    appendHistory(dir, line({ probe: 'jev-adjudication', service: 'jev', version: 'jev-1.16.0' }));
    const env = jevEnv({ HB_JEV_STUB_ANSWER: triggerAnswer(dir, model) });
    const results = await runProbes([probeOf('jev-adjudication')], createContext(dir, { env, now: fixedNow, print: () => {} }));
    assert.equal(results.length, model ? 2 : 1);
    assert.equal(results[0].record.result, 'error');
    assert.equal(results[0].record.version, model);
  }
});

test('a Jev answer naming a new model runs the other Jev probe once, even when --only named one', async () => {
  const dir = project('jev-trigger');
  appendHistory(dir, line({ probe: 'jev-adjudication', service: 'jev', version: 'jev-1.13.0' }));
  const lines = [];
  const ctx = createContext(dir, {
    env: jevEnv({ HB_JEV_STUB_ANSWER: triggerAnswer(dir) }),
    now: fixedNow,
    print: (l) => lines.push(l),
  });
  const results = await runProbes([probeOf('jev-adjudication')], ctx);
  assert.deepEqual(results.map((r) => r.record.probe), ['jev-adjudication', 'jev-acceptance']);
  assert.equal(results[0].record.result, 'unchanged');
  assert.equal(results[0].record.version, 'jev-1.16.0');
  assert.ok(lines.includes('Jev answered with jev-1.16.0 after jev-1.13.0; running jev-acceptance'));
  const history = readHistory(dir);
  assert.equal(history.length, 3);
  assert.deepEqual(history.slice(1).map((r) => r.version), ['jev-1.16.0', 'jev-1.16.0'], 'the history records the new model');
});

test('a Jev answer naming the same model runs only the probes named, and no probe twice', async () => {
  const dir = project('jev-same');
  appendHistory(dir, line({ probe: 'jev-adjudication', service: 'jev', version: 'jev-1.16.0' }));
  const lines = [];
  const ctx = createContext(dir, {
    env: jevEnv({ HB_JEV_STUB_ANSWER: triggerAnswer(dir) }),
    now: fixedNow,
    print: (l) => lines.push(l),
  });
  const one = await runProbes([probeOf('jev-adjudication')], ctx);
  assert.deepEqual(one.map((r) => r.record.probe), ['jev-adjudication']);
  assert.equal(readHistory(dir).length, 2);
  assert.doesNotMatch(lines.join('\n'), /Jev answered with/);
  const both = await runProbes([probeOf('jev-adjudication'), probeOf('jev-acceptance')], ctx);
  assert.deepEqual(both.map((r) => r.record.probe), ['jev-adjudication', 'jev-acceptance'], 'a probe already named is not repeated');
  assert.equal(readHistory(dir).length, 4);
});

test('only the automatic Jev trigger adds a probe; another service never does', async () => {
  const dir = project('jev-other');
  const lines = [];
  const ctx = createContext(dir, { env: archonEnv(), now: fixedNow, print: (l) => lines.push(l) });
  appendHistory(dir, line({ probe: 'jev-adjudication', service: 'jev', version: 'jev-1.13.0' }));
  const results = await runProbes([probeOf('archon-default-assistant')], ctx);
  assert.deepEqual(results.map((r) => r.record.probe), ['archon-default-assistant']);
  assert.deepEqual(readHistory(dir).map((r) => r.probe), ['jev-adjudication', 'archon-default-assistant']);
});

// --- doctor ----------------------------------------------------------------------------------------

test('hb doctor reports each service\'s last attempt and a weekly DeepSeek reminder without calling a service', () => {
  const dir = project('doctor');
  appendHistory(dir, line({ probe: 'archon-cancel', service: 'archon', version: '0.13.2', result: 'changed' }));
  appendHistory(dir, line({ probe: 'jev-adjudication', service: 'jev', version: 'jev-1.14.0', result: 'refused' }));
  appendHistory(dir, line({ probe: 'deepseek-review', service: 'deepseek', version: 'deepseek-flash', time: '2026-11-01T00:00:00.000Z' }));
  const before = fs.readFileSync(statePath(dir, 'probe-history.jsonl'), 'utf8');
  const report = doctor(dir, { now: () => new Date('2026-11-09T00:00:00.000Z') });
  assert.deepEqual(report.probes, {
    archon: { time: '2026-11-01T00:00:00.000Z', version: '0.13.2', result: 'changed' },
    jev: { time: '2026-11-01T00:00:00.000Z', version: 'jev-1.14.0', result: 'refused' },
    deepseek: { time: '2026-11-01T00:00:00.000Z', version: 'deepseek-flash', result: 'unchanged' },
  });
  assert.match(report.probeReminder, /^probe due: the last successful DeepSeek observation was 2026-11-01/);
  assert.equal(fs.readFileSync(statePath(dir, 'probe-history.jsonl'), 'utf8'), before, 'doctor writes no history');
  const lines = [];
  const log = console.log;
  console.log = (l = '') => lines.push(String(l));
  try { printDoctor(report); } finally { console.log = log; }
  const text = lines.join('\n');
  assert.ok(lines.includes('probe archon 2026-11-01T00:00:00.000Z 0.13.2 changed'));
  assert.ok(lines.includes('probe jev 2026-11-01T00:00:00.000Z jev-1.14.0 refused'));
  assert.ok(lines.includes('probe deepseek 2026-11-01T00:00:00.000Z deepseek-flash unchanged'));
  assert.ok(text.includes('run hb probe --only deepseek-groom,deepseek-review --paid'));
});

test('the reminder clears while the last successful observation is within 7 days, and a project with none is due', () => {
  const fresh = project('doctor-fresh');
  appendHistory(fresh, line({ service: 'deepseek', version: 'deepseek-flash', time: '2026-11-06T00:00:00.000Z' }));
  assert.equal(doctor(fresh, { now: () => new Date('2026-11-13T00:00:00.000Z') }).probeReminder, null);
  assert.match(doctor(project('doctor-none'), { now: fixedNow }).probeReminder, /^probe due: no successful DeepSeek observation is recorded/);
  const never = project('doctor-never');
  const report = doctor(never, { now: fixedNow });
  assert.deepEqual(report.probes, { archon: null, jev: null, deepseek: null });
  assert.equal(probeReminder(never, { now: fixedNow, history: [] }).startsWith('probe due: no successful'), true);
});

test('hb doctor --json carries each service last attempt, its version and its result', () => {
  const dir = project('doctor-cli');
  appendHistory(dir, line({ probe: 'archon-cancel', service: 'archon', version: '0.13.2', result: 'unchanged' }));
  appendHistory(dir, line({ probe: 'deepseek-groom', service: 'deepseek', version: 'deepseek-flash', time: '2020-01-01T00:00:00.000Z' }));
  const res = spawnSync(process.execPath, [path.join(repoRoot, 'bin/hb.mjs'), '--project', dir, 'doctor', '--json'], {
    cwd: repoRoot, encoding: 'utf8', env: process.env, windowsHide: true, timeout: 120_000,
  });
  const report = JSON.parse(res.stdout);
  assert.deepEqual(report.probes.archon, { time: '2026-11-01T00:00:00.000Z', version: '0.13.2', result: 'unchanged' });
  assert.equal(report.probes.jev, null);
  assert.deepEqual(report.probes.deepseek, { time: '2020-01-01T00:00:00.000Z', version: 'deepseek-flash', result: 'unchanged' });
  assert.match(report.probeReminder, /^probe due: the last successful DeepSeek observation was 2020-01-01/);
});
