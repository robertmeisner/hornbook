// DH-1969: a run Archon still shows as running whose owner process on this machine is gone (after a restart or a kill)
// reads as stopped in hb brief, hb watch --all and hb report, and hb run --check, --cancel and --resume each answer with
// the way on: for a build first hb run --resume, which goes on with it (DH-2801), and then hb run --wait, which saves its
// work so that it can be given up. Any other workflow gets hb run --wait alone. A live owner, or an owner on another machine, still reads as running.
// On Windows a later program soon has the number of that process; hb's own note on the owner tells it apart (DH-3205).
// The display cases feed fixture Archon rows to the readers in-process; the command cases run bin/hb.mjs against the
// stand-in Archon. The dead owner is DEAD_PID, which installDeadPid() (and the OS) answer as gone.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { TEST_TMP } from './temp-root.mjs';
import { publishStandInState, standInSource } from './archon-stand-in.mjs';
import { DEAD_PID, installDeadPid } from './dead-pid.mjs';
import { setup, snapshot } from './backlog-helpers.mjs';
import { ledgerFiles, releaseContent, writeLock, writeWorkflows } from './release-fixture.mjs';
import { placeStandIn } from './stand-in-binary.mjs';
import { hbHere } from './hb-here.mjs';
import { noteOwner, playLaterProgram, playWindows, withOriginalHolder } from './later-program.mjs';
import { ownerGone } from '../src/archon.mjs';
import { brief, briefText } from '../src/brief.mjs';
import { readInFlight, watchAll } from '../src/waiting.mjs';
import { checkoutOf, report, render } from '../src/report.mjs';
import { builderIdentity } from '../src/build.mjs';
import { hostPath, importHost } from '../src/host.mjs';

after(installDeadPid());

const ROOT = path.resolve(import.meta.dirname, '..');
const NOW = '2026-12-12T13:40:00.000Z';
const STARTED = '2026-12-12T01:50:00.000Z';
const UUID = 'abcdef01-2345-4789-abcd-ef0123456789';
const DEAD = { host: os.hostname(), pid: DEAD_PID };
const LIVE = { host: os.hostname(), pid: process.pid };
const REMOTE = { host: `not-${os.hostname()}`, pid: DEAD_PID };
const GONE = /its process is gone/;
const waitFor = (id) => new RegExp(`hb run --wait ${id} --as `);

// Both commands, the one that goes on with the build first.
const waysOn = (id) => new RegExp(`hb run --resume ${id} --as .*hb run --wait ${id} --as `);

const row = (id, owner, origin) => ({
  id, workflow_name: 'hornbook-task', status: 'running', user_message: 'Backlog task DH-7 (version 1): x', current_step_name: 'review-r1',
  started_at: STARTED, metadata: { execution_owner: owner, ...(origin && { workflow_source: { origin } }) },
});
const client = (rows) => ({ runs: () => ({ runs: rows }), get: () => ({}) });

// watchAll over readInFlight with the fixture client: one read repeats, and the sleep returns at once.
async function watched(rows) {
  const lines = [];
  await watchAll('/nowhere', {
    actor: 'claude:coord', maxMinutes: 1, everySeconds: 60, read: (p, o) => readInFlight(p, { ...o, client: client(rows) }),
    waiting: () => ({ items: [], unavailable: {} }), parks: () => ({ parks: new Map() }), say: (l) => lines.push(l), sleep: async () => {}, now: () => NOW,
  });
  return lines.filter((l) => !l.startsWith('unavailable: '));
}

const briefProject = () => snapshot('owner-gone brief', () => setup(0)).project;
// A plain checkout with no backlog: the report's ledger part is unavailable and counts nothing.
function reportProject() {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'owner-gone-report-'));
  spawnSync('git', ['init', '-q', '-b', 'main', dir], { windowsHide: true });
  return dir;
}
const panel = (project, rows) => report(project, { now: NOW, runs: async () => ({ runs: rows }), env: { ...process.env, DEEPSEEK_API_KEY: '' }, ui: async () => null });

test('the brief and the watch show a build whose process is gone as stopped, with the command that goes on with it first', async () => {
  const dead = row(UUID, DEAD);
  const text = briefText(brief(briefProject(), { fetch: false, now: NOW, archon: client([dead]) }), NOW);
  const line = text.split('\n').find((l) => l.startsWith('  abcdef01 '));
  assert.match(line, GONE);
  assert.match(line, waysOn(UUID));
  assert.doesNotMatch(line, /elapsed/);

  const lines = await watched([dead]);
  const pending = lines.filter((l) => l.startsWith('PENDING: '));
  assert.equal(pending.length, 1, lines.join('\n'));
  assert.match(pending[0], new RegExp(`^PENDING: run ${UUID} `));
  assert.match(pending[0], GONE);
  assert.match(pending[0], waysOn(UUID));
  assert.match(pending[0], /hb run --wait abcdef01-2345-4789-abcd-ef0123456789 --as claude:coord/);
  assert.equal(lines.at(-1), `RESULT: needs-coordinator ${UUID}`);
});

test('the report lists a run whose process is gone under Needs you and counts it there, not as running', async () => {
  const project = reportProject();
  const data = await panel(project, [row(UUID, DEAD, checkoutOf(project))]);
  assert.equal(data.status, '0 running · 1 needs you · 0 ready');
  const item = data.needsYou.find((i) => i.id === 'abcdef01');
  assert.ok(item, JSON.stringify(data.needsYou));
  assert.match(item.result, GONE);
  assert.match(item.result, waysOn(UUID));
  assert.ok(!data.running.some((i) => i.id === 'abcdef01'), JSON.stringify(data.running));
  assert.match(render(data).split('### Done')[0], /### Needs you\n(?:- .*\n)*- abcdef01 — Run stopped: .*hb run --wait abcdef01-/);
});

// Only a build can be resumed: a refinement run keeps the text it had.
test('a refinement run whose process is gone is never offered a resume', async () => {
  const project = reportProject();
  const groom = { ...row(UUID, DEAD, checkoutOf(project)), workflow_name: 'hornbook-groom' };
  const text = briefText(brief(briefProject(), { fetch: false, now: NOW, archon: client([groom]) }), NOW);
  const said = [text.split('\n').find((l) => l.startsWith('  abcdef01 ')), (await watched([groom])).find((l) => l.startsWith('PENDING: ')),
    (await panel(project, [groom])).needsYou.find((i) => i.id === 'abcdef01').result];
  for (const line of said) {
    assert.match(line, GONE);
    assert.match(line, waitFor(UUID));
    assert.doesNotMatch(line, /--resume/);
  }
});

for (const [name, owner] of [['a live owner on this machine', LIVE], ['an owner on another machine', REMOTE]]) {
  test(`a run with ${name} still reads as running in the brief, the watch and the report`, async () => {
    const r = row(UUID, owner);
    const text = briefText(brief(briefProject(), { fetch: false, now: NOW, archon: client([r]) }), NOW);
    assert.match(text, /\n {2}abcdef01 hornbook-task DH-7 running step review-r1 elapsed 11h 50m/);
    assert.doesNotMatch(text, GONE);

    const lines = await watched([r]);
    assert.ok(!lines.some((l) => l.startsWith('PENDING: ')), lines.join('\n'));
    assert.equal(lines.at(-1), `RESULT: active ${UUID}`);

    const project = reportProject();
    const data = await panel(project, [row(UUID, owner, checkoutOf(project))]);
    assert.equal(data.status, '1 running · 0 need you · 0 ready');
    assert.deepEqual(data.running.find((i) => i.id === 'abcdef01'), { id: 'abcdef01', outcome: 'task', result: 'review-r1, 11h 50m' });
  });
}

// DH-3205: each case has a run id of its own, because the notes stand in one store.
test('a run is cut off although a later program has its number, when hb noted that number before the program started', (t) => {
  const cutOff = (id, owner = LIVE) => ownerGone({ id, metadata: { execution_owner: owner } });
  noteOwner('noted', process.pid);
  assert.equal(withOriginalHolder(() => cutOff('noted')), false, 'the owner itself still runs');
  playLaterProgram(t);
  assert.equal(cutOff('noted'), true);
  assert.equal(cutOff('noted', { ...LIVE, host: REMOTE.host }), false, 'the note says nothing about another computer');
  assert.equal(cutOff('without-a-note'), false);
  noteOwner('other-number', process.pid + 1);
  assert.equal(cutOff('other-number'), false, 'a note counts only for its own number');
  noteOwner('just-noted', process.pid, new Date());
  assert.equal(cutOff('just-noted'), false);
  assert.equal(cutOff('../noted'), false, 'an id that is no file name has no note');
});

test('the brief shows a build as cut off although a later program has its number', (t) => {
  const project = briefProject();
  const textOf = (id) => briefText(brief(project, { fetch: false, now: NOW, archon: client([row(id, LIVE)]) }), NOW);
  const noted = 'abcdef01-0000-4000-8000-000000000001';
  noteOwner(noted, process.pid);
  playLaterProgram(t);
  const line = textOf(noted).split('\n').find((l) => l.startsWith('  abcdef01 '));
  assert.match(line, GONE);
  assert.match(line, waysOn(noted));
  assert.match(textOf('abcdef01-0000-4000-8000-000000000002'), /abcdef01 hornbook-task DH-7 running step review-r1/);
});

// --- the commands, against the stand-in Archon (the same fixture as test/run-wait.test.mjs) ---

const root = fs.mkdtempSync(path.join(TEST_TMP, 'owner-gone-'));
const home = path.join(root, 'home');
const p = path.join(root, 'project');
const STATE = path.join(root, 'state');
const bin = path.join(home, '.dev-harness/tools/archon/0.14.0', path.basename(process.execPath));
const plat = `${process.platform}-${process.arch}`;
fs.mkdirSync(path.dirname(bin), { recursive: true });
placeStandIn(bin);
const relDir = path.join(p, '.harness/releases/test');
fs.mkdirSync(relDir, { recursive: true });
fs.mkdirSync(STATE, { recursive: true });
spawnSync('git', ['init', '-q', '-b', 'main', p], { windowsHide: true });
const gates = { 'hornbook-task': ['x'] };
writeWorkflows(relDir, gates);
const tools = { archon: { version: '0.14.0', bin: { [plat]: path.basename(process.execPath) } } };
const lockFingerprint = writeLock(relDir, tools);
const content = releaseContent(relDir);
const builder = builderIdentity();
fs.writeFileSync(path.join(p, '.harness/active.json'), JSON.stringify({ release: 'test', content, lockFingerprint, builder }));
fs.writeFileSync(path.join(p, '.harness/ledger.json'), JSON.stringify({ release: 'test', files: ledgerFiles(relDir), preexisting: {}, reused: {} }));
fs.writeFileSync(path.join(relDir, 'release.json'), JSON.stringify({ id: 'test', content, lockFingerprint, skills: {}, gates, tools }));
spawnSync('git', ['add', '-f', '.harness/active.json', '.harness/ledger.json'], { cwd: p, windowsHide: true });
spawnSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'release'], { cwd: p, windowsHide: true });
const baseline = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: p, encoding: 'utf8', windowsHide: true }).stdout.trim();
const artifacts = path.join(root, 'artifacts/runs', UUID);
fs.mkdirSync(artifacts, { recursive: true });
fs.writeFileSync(path.join(artifacts, 'provenance.json'), JSON.stringify({ release: 'test', lockFingerprint, builder, baseline }));
importHost(ROOT, builder, { HB_HOME: home });
const shim = path.join(root, 'shim.cjs');
fs.writeFileSync(shim, standInSource({ STATE, PIPE: path.join(root, 'ipc'), UUID, HELLO_GRANDCHILD: '' }));
publishStandInState(fs, STATE, { runs: [{ ...row(UUID, DEAD, p), transcript_path: path.join(root, 'logs', `${UUID}.jsonl`), checkout_baseline: { commit: baseline } }] });
const env = { ...process.env, HB_HOME: home, NODE_OPTIONS: `--require="${shim.replaceAll('\\', '/')}"` };
const hb = (...args) => spawnSync(process.execPath, [path.join(ROOT, 'bin/hb.mjs'), 'run', ...args, '--project', p], { encoding: 'utf8', env, windowsHide: true });

for (const [name, args] of [['--check', ['--check', UUID, '--as', 'claude:coord']], ['--cancel', ['--cancel', UUID]], ['--adopt', ['--adopt', UUID, '--as', 'claude:coord']], ['--resume', ['--resume', UUID, '--as', 'claude:coord']]]) {
  test(`hb run ${name} on a run whose process is gone names hb run --wait and exits 1`, () => {
    const cli = hb(...args);
    assert.equal(cli.status, 1, `${cli.stdout}\n${cli.stderr}`);
    assert.match(cli.stderr, GONE);
    // The refused resume itself names only what is left.
    assert.match(cli.stderr, name === '--resume' ? waitFor(UUID) : waysOn(UUID));
  });
}

test('hb run --check --json on such a run keeps one JSON result whose next action names both commands', () => {
  const cli = hb('--check', UUID, '--as', 'claude:coord', '--json');
  assert.equal(cli.status, 1, cli.stderr);
  const result = JSON.parse(cli.stdout);
  assert.equal(result.verdict, 'running');
  assert.equal(result.actionable.next_action, `go on with it: hb run --resume ${UUID} --as <claimant>; or give the run up: hb run --wait ${UUID} --as claude:coord`);
  assert.match(cli.stderr, GONE);
});

test('hb run --check says the same of a run whose number a later program has', async (t) => {
  publishStandInState(fs, STATE, { runs: [{ ...row(UUID, LIVE, p), transcript_path: path.join(root, 'logs', `${UUID}.jsonl`), checkout_baseline: { commit: baseline } }] });
  // The check belongs to the hb copy the release is bound to, so that copy is loaded and plays Windows.
  const host = hostPath(builder, { HB_HOME: home });
  const { startTimes } = await import(pathToFileURL(path.join(host, 'components/backlog/lib/process-tree.mjs')).href);
  const check = () => hbHere(host, { opts: { check: UUID, as: 'claude:coord' }, project: p, env });
  t.after(playWindows(new Date(), {}, startTimes));
  assert.doesNotMatch((await check()).stderr, GONE, 'without a note the run reads as running');
  const before = process.env.HB_HOME;
  process.env.HB_HOME = home;
  try { noteOwner(UUID, process.pid); } finally { if (before === undefined) delete process.env.HB_HOME; else process.env.HB_HOME = before; }
  const gone = await check();
  assert.equal(gone.status, 1, gone.stdout);
  assert.match(gone.stderr, GONE);
  assert.match(gone.stderr, waysOn(UUID));
});
