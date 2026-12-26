// DH-1866: a run whose journal already holds an `interrupted` line for its ending is not checked again by hb pump, so a
// pump started after a release does not repeat the check of an old interruption. A run that ended again after that line
// (resumed, then ended) is still checked. The journal is a real runs.jsonl in a temporary project read by
// projectIo(...); every other fact and action is a fake.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { statePath } from '../src/names.mjs';
import { projectIo, pumpCycle } from '../src/pump.mjs';
import { removeFolder } from './remove-folder.mjs';
import { TEST_TMP } from './temp-root.mjs';

const NOW = Date.parse('2026-12-10T12:00:00Z');
const ACTOR = 'claude:coordinator';
const ENDED = NOW - 10 * 60000;

const buildRun = (id, fields = {}) => ({ id, workflow: 'hornbook-task', task: 'DH-7', status: 'failed', stale: false, live: false, started: ENDED - 60000, ended: ENDED, ...fields });
const stopped = (id, at) => ({ run: id, workflow: 'hornbook-task', verdict: 'interrupted', cause: 'SIGTERM', signal: 'SIGTERM', at: new Date(at).toISOString() });

let n = 0;
async function cycle({ journal, runs }) {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, `interrupted-check-${++n}-`));
  fs.mkdirSync(statePath(dir, ''), { recursive: true });
  fs.writeFileSync(statePath(dir, 'runs.jsonl'), journal.map((l) => JSON.stringify(l)).join('\n') + '\n');
  const real = projectIo(dir, ACTOR);
  const calls = [], lines = [];
  const io = {
    runs: () => runs.map((r) => ({ ...r })),
    recorded: () => real.recorded(),
    interruptedAt: () => real.interruptedAt(),
    check(id) { calls.push(`check ${id}`); return { status: 'failed', verdict: 'interrupted', problems: [`run ${id} was stopped from outside`], recorded: null }; },
    roles: () => ({ coordinator: ACTOR, po: ACTOR }),
    propose: () => ({ ids: [], free: 0 }),
    refining: () => [],
    status: () => ({ stage: 'IMPLEMENTING', condition: null }),
    brief: () => ({ claims: [], decisions: [], next: [] }),
    running: () => [],
    launches: () => ({ tasks: [], unnamed: [] }),
  };
  try {
    await pumpCycle({ actor: ACTOR, builds: 0, grooms: 0, io, now: NOW, say: (line) => lines.push(line) });
  } finally {
    removeFolder(dir);
  }
  return { checks: calls.filter((c) => c.startsWith('check')), lines };
}

test('an interrupted run already recorded for its ending is not checked again', async () => {
  const { checks, lines } = await cycle({ journal: [stopped('build-stopped', ENDED)], runs: [buildRun('build-stopped')] });
  assert.deepEqual(checks, []);
  assert.deepEqual(lines.filter((l) => l.startsWith('checked ')), []);
});

test('a run that ended after its recorded interruption is checked', async () => {
  const { checks } = await cycle({ journal: [stopped('build-resumed', ENDED - 30 * 60000)], runs: [buildRun('build-resumed')] });
  assert.deepEqual(checks, ['check build-resumed']);
});
