// DH-1821: a groom stopped from outside (the run journal's `interrupted` verdict) counts as no groom for hb pump: its
// REFINING task gets a new groom in the next free groom place, and the pump says which run was stopped. A running or a
// passed groom still keeps the task from a second groom. The journal is a real runs.jsonl in a temporary project read
// by projectIo(...).recorded(); every other fact and action is a fake.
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

const groomRun = (id, status, fields = {}) => ({ id, workflow: 'hornbook-groom', task: 'DH-7', status, stale: false, live: false, started: ENDED - 60000, ended: ENDED, ...fields });

let n = 0;
function project(lines) {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, `interrupted-groom-${++n}-`));
  fs.mkdirSync(statePath(dir, ''), { recursive: true });
  fs.writeFileSync(statePath(dir, 'runs.jsonl'), lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
  return dir;
}

// One cycle with one free groom place and nothing READY to build.
async function cycle({ journal, runs }) {
  const dir = project(journal);
  const calls = [], lines = [];
  const io = {
    runs: () => runs.map((r) => ({ ...r })),
    recorded: () => projectIo(dir, ACTOR).recorded(),
    check(id) { calls.push(`check ${id}`); return { status: 'failed', verdict: 'interrupted', problems: [`run ${id} was stopped from outside`], recorded: null }; },
    start(workflow, task) { calls.push(`start ${workflow} ${task}`); return { run: `new-${workflow}` }; },
    propose: () => ({ ids: [], free: 0 }),
    claim(id) { calls.push(`claim ${id}`); },
    refresh: () => ({ outcome: 'no-op' }),
    roles: () => ({ coordinator: ACTOR, po: ACTOR }),
    refining: () => [{ id: 'DH-7', condition: null }],
    status: () => ({ stage: 'REFINING', condition: null }),
    brief: () => ({ claims: [], decisions: [], next: [] }),
    running: () => [],
    launches: () => ({ tasks: [], unnamed: [] }),
  };
  await pumpCycle({ actor: ACTOR, builds: 0, grooms: 1, io, now: NOW, say: (line) => lines.push(line) });
  removeFolder(dir);
  return { calls, lines };
}

test('a task whose only groom was interrupted is groomed again, and the pump names the stopped run', async () => {
  const { calls, lines } = await cycle({
    journal: [{ run: 'groom-stopped', workflow: 'hornbook-groom', verdict: 'interrupted', cause: 'SIGTERM', signal: 'SIGTERM', at: new Date(ENDED).toISOString() }],
    runs: [groomRun('groom-stopped', 'failed')],
  });
  assert.deepEqual(calls.filter((c) => c.startsWith('start')), ['start hornbook-groom DH-7']);
  assert.ok(lines.some((l) => l.includes('groom-stopped') && /stopped from outside/.test(l) && /DH-7/.test(l)), lines.join('\n'));
  assert.deepEqual(lines.filter((l) => l.startsWith('NEEDS COORDINATOR:')), []);
});

test('a running groom keeps its task from a second groom', async () => {
  const { calls } = await cycle({ journal: [], runs: [groomRun('groom-live', 'running', { live: true, ended: undefined })] });
  assert.deepEqual(calls.filter((c) => c.startsWith('start hornbook-groom')), []);
});

test('a passed groom keeps its task from a second groom', async () => {
  const { calls } = await cycle({
    journal: [{ run: 'groom-passed', workflow: 'hornbook-groom', verdict: 'passed', at: new Date(ENDED).toISOString() }],
    runs: [groomRun('groom-passed', 'completed')],
  });
  assert.deepEqual(calls.filter((c) => c.startsWith('start hornbook-groom')), []);
});
