// DH-1707: a run a stopped pump left pending never starts, so hb run --retire settles it: Archon abandons it first, and
// only a status read back as settled lets the retirement line in. The brief marks such a run stale with that command, and
// hb run --cancel, which has no supervisor for it, names the command too. retireSettledRun, brief() and cancelDetached
// are called in-process; Archon is the stand-in under tools/archon/, set up as in test/run-retire.test.mjs.
import { after, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { TEST_TMP } from './temp-root.mjs';
import { publishStandInState, standInSource } from './archon-stand-in.mjs';
import { retireSettledRun } from '../src/run-cancel.mjs';
import { brief, briefText } from '../src/brief.mjs';
import { cancelDetached } from '../src/detach.mjs';
import { builderIdentity } from '../src/build.mjs';
import { installWorkflows, ledgerFiles, releaseContent, writeLock, writeWorkflows } from './release-fixture.mjs';
import { placeStandIn } from './stand-in-binary.mjs';

const NOW = '2000-01-01T00:00:00.000Z';
const ago = (minutes) => new Date(Date.parse(NOW) - minutes * 60000).toISOString();
const BY = 'claude:retire';
const RETIRE_HINT = (id) => `hb run --retire ${id} --as <you> --reason "<why>"`;

const root = fs.mkdtempSync(path.join(TEST_TMP, 'run-retire-pending-'));
const home = path.join(root, 'home');
const p = path.join(root, 'project');
const STATE = path.join(root, 'state');
const plat = `${process.platform}-${process.arch}`;
placeStandIn(path.join(home, '.dev-harness/tools/archon/0.14.0', path.basename(process.execPath)));
const rel = path.join(p, '.harness/releases/test');
fs.mkdirSync(rel, { recursive: true });
fs.mkdirSync(STATE, { recursive: true });
spawnSync('git', ['init', '-q', '-b', 'main', p], { windowsHide: true });
const gates = { 'hornbook-selftest': ['x'] };
writeWorkflows(rel, gates);
installWorkflows(p, rel);
const tools = { archon: { version: '0.14.0', bin: { [plat]: path.basename(process.execPath) } } };
const lockFingerprint = writeLock(rel, tools);
const content = releaseContent(rel);
fs.writeFileSync(path.join(p, '.harness/active.json'), JSON.stringify({ release: 'test', content, lockFingerprint, builder: builderIdentity() }));
fs.writeFileSync(path.join(p, '.harness/ledger.json'), JSON.stringify({ release: 'test', files: ledgerFiles(rel), preexisting: {}, reused: {} }));
fs.writeFileSync(path.join(rel, 'release.json'), JSON.stringify({ id: 'test', content, lockFingerprint, skills: {}, gates, tools }));

// A working folder that holds one uncommitted file.
const dirtyWt = path.join(root, 'dirty-wt');
spawnSync('git', ['init', '-q', dirtyWt], { windowsHide: true });
fs.writeFileSync(path.join(dirtyWt, 'unsaved.txt'), 'work\n');

const pending = (id, extra = {}) => ({ id, workflow_name: 'hornbook-task', user_message: `Backlog task DH-9 - do it`, status: 'pending',
  started_at: ago(120), metadata: {}, nodes: [], transcript_path: path.join(root, 'logs', `${id}.jsonl`), ...extra });
const ELIGIBLE = 'dddddddd-4444-4444-8444-444444444444';
const YOUNG = 'eeeeeeee-5555-4555-8555-555555555555';
const OWNED = 'ffffffff-6666-4666-8666-666666666666';
const STEPPED = 'abababab-7777-4777-8777-777777777777';
const DIRTY = 'cdcdcdcd-8888-4888-8888-888888888888';
const KEPT = 'efefefef-9999-4999-8999-999999999999';
const rows = [
  pending(ELIGIBLE),
  pending(YOUNG, { started_at: ago(5) }),
  pending(OWNED, { metadata: { execution_owner: { host: 'elsewhere', pid: 4242 } } }),
  pending(STEPPED, { current_step_name: 'implement' }),
  pending(DIRTY, { working_path: dirtyWt }),
  pending(KEPT),
];
publishStandInState(fs, STATE, { runs: rows });
const shim = path.join(root, 'shim.cjs');
fs.writeFileSync(shim, standInSource({ STATE, PIPE: path.join(root, 'ipc'), UUID: ELIGIBLE, HELLO_GRANDCHILD: '' }));
const previous = Object.fromEntries(['HB_HOME', 'NODE_OPTIONS'].map((k) => [k, process.env[k]]));
Object.assign(process.env, { HB_HOME: home, NODE_OPTIONS: `--require="${shim.replaceAll('\\', '/')}"` });
after(() => { for (const [k, v] of Object.entries(previous)) if (v === undefined) delete process.env[k]; else process.env[k] = v; });

const journal = path.join(p, '.harness/runs.jsonl');
const lines = () => (fs.existsSync(journal) ? fs.readFileSync(journal, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
const stateRuns = () => JSON.parse(fs.readFileSync(path.join(STATE, 'state.json'), 'utf8')).runs;
const statusOf = (id) => stateRuns().find((r) => r.id === id)?.status;
const retire = (runId) => retireSettledRun(p, { runId, actor: BY, reason: 'the pump stopped before it ran', runs: stateRuns(), now: NOW });
// The brief's Archon client over the stand-in's own run list.
const client = { runs: () => ({ runs: stateRuns() }), get: (id) => stateRuns().find((r) => r.id === id) };

describe('a pending run that never started', () => {
  test('is marked stale in the brief, naming hb run --retire with its full id', () => {
    const out = brief(p, { fetch: false, now: NOW, archon: client });
    const row = out.runs.active.find((r) => r.id === ELIGIBLE.slice(0, 8));
    assert.equal(row.stale, true);
    assert.equal(row.next, RETIRE_HINT(ELIGIBLE));
    for (const id of [YOUNG, OWNED, STEPPED]) assert.ok(!out.runs.active.find((r) => r.id === id.slice(0, 8)).stale, `${id} is not stale`);
    const line = briefText(out, NOW).split('\n').find((l) => l.startsWith(`  ${ELIGIBLE.slice(0, 8)} `));
    assert.ok(line.includes(RETIRE_HINT(ELIGIBLE)), line);
    assert.ok(!line.includes('its task is DONE or CLOSED'), line);
  });

  test('guard cases are refused, stay pending in Archon and write nothing', () => {
    fs.writeFileSync(path.join(STATE, 'abandon.keep'), '');
    try {
      // KEPT: the stand-in keeps the run pending after workflow abandon, so the abandon is unconfirmed.
      for (const id of [YOUNG, OWNED, STEPPED, DIRTY, KEPT]) {
        assert.throws(() => retire(id), /nothing recorded/, id);
        assert.equal(statusOf(id), 'pending', id);
        assert.deepEqual(lines(), [], id);
      }
    } finally { fs.rmSync(path.join(STATE, 'abandon.keep')); }
    assert.ok(fs.existsSync(path.join(dirtyWt, 'unsaved.txt')), 'the uncommitted file stays');
  });

  test('a refusal says why: the uncommitted files, or the abandon Archon did not confirm', () => {
    assert.throws(() => retire(DIRTY), /holds 1 uncommitted file \(unsaved\.txt\).*nothing abandoned, nothing recorded/);
    fs.writeFileSync(path.join(STATE, 'abandon.keep'), '');
    try { assert.throws(() => retire(KEPT), /asked to abandon, but Archon reports it pending.*nothing recorded/); }
    finally { fs.rmSync(path.join(STATE, 'abandon.keep')); }
    assert.deepEqual(lines(), []);
  });

  test('is abandoned in Archon, then retired with one line, and leaves the brief', () => {
    const line = retire(ELIGIBLE);
    assert.equal(line.retired, true);
    assert.equal(statusOf(ELIGIBLE), 'cancelled');
    const mine = lines().filter((l) => l.run === ELIGIBLE);
    assert.equal(mine.length, 1, 'exactly one line');
    assert.deepEqual([mine[0].retired, mine[0].by, mine[0].workflow, mine[0].archonStatus], [true, BY, 'hornbook-task', 'cancelled']);
    assert.ok(!('verdict' in mine[0]), 'no verdict is invented');

    const out = brief(p, { fetch: false, now: NOW, archon: client });
    assert.ok(!out.runs.active.some((r) => r.id === ELIGIBLE.slice(0, 8)), 'not in runs in progress');
    const toRecord = Array.isArray(out.runs.toRecord) ? out.runs.toRecord : out.runs.toRecord.entries ?? [];
    assert.ok(!toRecord.some((e) => e.run === ELIGIBLE || e.runs?.includes(ELIGIBLE)), 'not in runs to record');
  });
});

describe('hb run --cancel of a run with no launch line', () => {
  test('names hb run --retire, with and without a run journal', async () => {
    const bare = path.join(root, 'bare');
    fs.mkdirSync(path.join(bare, '.harness'), { recursive: true });
    await assert.rejects(cancelDetached(bare, KEPT), (e) => e.message.includes(RETIRE_HINT(KEPT)) && /no launch journal/.test(e.message));
    fs.writeFileSync(path.join(bare, '.harness/runs.jsonl'), `${JSON.stringify({ run: ELIGIBLE, retired: true, reason: 'x', by: BY })}\n`);
    await assert.rejects(cancelDetached(bare, KEPT), (e) => e.message.includes(RETIRE_HINT(KEPT)) && /supervisor ownership is missing/.test(e.message));
  });
});
