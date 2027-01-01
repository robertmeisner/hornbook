// DH-2221: hb run --answer refuses, before anything is recorded or Archon is started, while an Archon console is live in
// the run's Archon home (its server.json names a live pid); a missing server.json or a finished pid holds nothing.
// Offline: the run's home is bound as withRunHome binds it, and Archon's read and exec are injected, as in answer-merges.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { TEST_TMP } from './temp-root.mjs';
import { answerRun } from '../src/run-answer.mjs';
import { withArchonHome } from '../src/archon-home.mjs';
import { treeHash } from '../src/util.mjs';
import { setup, task as ledgerTask } from './backlog-helpers.mjs';
import { hourAgo, noteOf, noteOwner, playLaterProgram } from './later-program.mjs';

// The ledger is changed and read at once, so no read may reuse a fetch (DH-1251).
process.env.HB_FETCH_WINDOW = '0';

const RUN = 'abcdef01-2345-4789-abcd-ef0123456789';
const ITEM = 'coordinator: choose the retry limit';

// A paused decision run of DH-1 whose one item the PO answered, with an Archon home of its own; as pausedRun in
// answer-merges.test.mjs, without a worktree.
function pausedRun() {
  const { project } = setup(1);
  const show = ledgerTask(project, ['show', 'DH-1', '--json']);
  const root = fs.mkdtempSync(path.join(TEST_TMP, 'hb-answer-console-'));
  const art = path.join(root, 'artifacts/runs', RUN);
  fs.mkdirSync(art, { recursive: true });
  const home = path.join(root, 'archon-home');
  fs.mkdirSync(home);
  const relDir = path.join(project, '.harness/releases/test');
  fs.mkdirSync(relDir, { recursive: true });
  const builder = { fingerprint: 'builder' };
  fs.writeFileSync(path.join(relDir, 'release.json'), JSON.stringify({
    id: 'test', lockFingerprint: 'lock', builder, content: treeHash(relDir),
    tools: { archon: { version: '0.16.0', bin: { [`${process.platform}-${process.arch}`]: path.basename(process.execPath) } } },
  }));
  fs.writeFileSync(path.join(project, '.harness/active.json'), JSON.stringify({ release: 'test', history: [] }));
  fs.writeFileSync(path.join(art, 'provenance.json'), JSON.stringify({ run: RUN, workflow: 'hornbook-task', release: 'test', lockFingerprint: 'lock', builder, criteriaSnapshot: { id: 'DH-1', version: show.version.slice(0, 12) } }));
  fs.writeFileSync(path.join(art, 'task-context.json'), JSON.stringify({ id: 'DH-1', version: show.version }));
  fs.writeFileSync(path.join(art, 'implement-stop.json'), JSON.stringify({ coordinatorItems: [ITEM], remaining: [ITEM] }));
  fs.writeFileSync(path.join(art, 'run-input.json'), JSON.stringify(['an earlier note']));
  fs.appendFileSync(path.join(project, '.harness/runs.jsonl'), JSON.stringify({ run: RUN, workflow: 'hornbook-task', verdict: 'paused', artifacts: art }) + '\n');
  ledgerTask(project, ['interpret', 'DH-1', '--run', RUN, '--question', ITEM, '--done', 'Chose three retries.'], { as: show.meta.po ?? 'claude:coord' });
  const detail = {
    id: RUN, workflow_name: 'hornbook-task', status: 'paused', transcript_path: path.join(root, 'logs', `${RUN}.jsonl`),
    metadata: { wait: { kind: 'attention', nodeId: 'implement-decision-wait', form: 'message', pauseId: 'occ-1', waitingSince: '2026-01-01T00:00:00.000Z' } },
  };
  return { project, art, home, detail };
}

// Answers in the run's bound home with a read that lifts the pause once the answer is sent; returns the exec's calls.
async function answer(run, calls = []) {
  let answered = false;
  const read = (_project, args) => (args.includes('--events') ? { events: [] } : answered ? { ...run.detail, status: 'running', metadata: {} } : run.detail);
  const exec = (bin, args) => { calls.push([bin, ...args]); answered = true; return { once: (event, cb) => { if (event === 'spawn') setImmediate(cb); }, unref: () => {} }; };
  await withArchonHome({ home: run.home, bin: 'fake-archon' }, () => answerRun(run.project, RUN, 'claude:coord', { read, exec, bin: 'fake-archon', sleep: async () => {}, now: () => '2026-01-01T00:01:00.000Z' }));
  return calls;
}

const server = (run, pid) => fs.writeFileSync(path.join(run.home, 'server.json'), JSON.stringify({ pid, port: 37729 }));

test("a live console in the run's Archon home holds the answer", async () => {
  const run = pausedRun();
  server(run, process.pid);
  noteOwner(RUN, process.pid);
  const note = noteOf(RUN);
  const inputFile = path.join(run.art, 'run-input.json');
  const before = fs.readFileSync(inputFile);
  const calls = [];
  await assert.rejects(answer(run, calls), (e) => {
    assert.match(e.message, new RegExp(`pid ${process.pid}\\b`));
    assert.match(e.message, /37729/);
    assert.match(e.message, /nothing recorded$/);
    // The pump keeps only the first 300 characters: they still say which console and what to do.
    const head = e.message.slice(0, 300);
    for (const words of [String(process.pid), 'end', 'answer again', 'fresh run']) assert.ok(head.includes(words), `"${words}" in: ${head}`);
    return true;
  });
  assert.equal(calls.length, 0);
  assert.deepEqual(fs.readFileSync(inputFile), before);
  assert.deepEqual(noteOf(RUN), note, "hb's note on the run's owner stays while nothing was answered");
});

test('no live console does not hold the answer', async () => {
  const none = pausedRun();
  assert.equal((await answer(none)).length, 1);
  const finished = pausedRun();
  const child = spawnSync(process.execPath, ['-e', ''], { windowsHide: true });
  assert.equal(child.status, 0);
  server(finished, child.pid);
  assert.equal((await answer(finished)).length, 1);
});

// DH-3205: server.json holds no time, so the file's own counts. The process that goes on with the answered run is one no hb
// program watches, so the note on the run's former owner goes.
test('a later program with the number of an ended console on Windows does not hold the answer', async (t) => {
  const run = pausedRun();
  server(run, process.pid);
  const file = path.join(run.home, 'server.json');
  fs.utimesSync(file, hourAgo(), hourAgo());
  noteOwner(RUN, process.pid);
  playLaterProgram(t);
  assert.equal((await answer(run)).length, 1);
  assert.equal(noteOf(RUN), null);
});
