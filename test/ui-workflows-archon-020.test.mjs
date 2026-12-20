import assert from 'node:assert/strict';
import test from 'node:test';
import { readUiHealth } from '../src/archon.mjs';
import { drawRun, liveRuns } from '../src/ui-workflows.mjs';

test('Archon 0.20 draws the checkout run from the registered project path', async () => {
  const consoleUrl = 'http://127.0.0.1:3090';
  const dir = '/work/my project';
  const run = { id: 'r1', workflow_name: 'build', metadata: { workflow_source: { origin: dir } } };
  const workflow = { name: 'build', nodes: [] };
  const replies = {
    '/api/health': { version: '0.20.0' },
    '/api/project/list': { projects: [{ id: 'other', path: '/other' }, { id: 'cb1', path: dir }] },
    '/api/dashboard/runs?codebaseId=cb1&limit=100': { runs: [run] },
    '/api/workflows/runs/r1': { run, events: [{ event_type: 'workflow_started' }] },
    '/api/workflows?cwd=%2Fwork%2Fmy%20project': { workflows: [{ workflow }] },
  };
  const requests = [];
  const fetchImpl = async (url, options) => {
    const { origin, pathname, search } = new URL(url);
    const key = pathname + search;
    requests.push(key);
    if (origin !== consoleUrl || (options.method ?? 'GET') !== 'GET' || !replies[key]) return new Response(null, { status: 404 });
    return Response.json(replies[key]);
  };
  assert.deepEqual(await readUiHealth(3090, { fetchImpl }), { version: '0.20.0' });
  const live = await liveRuns({ dir }, { consoleUrl, fetchImpl }, { launched: new Set() });
  assert.deepEqual(live.unavailable, []);
  assert.deepEqual(live.runs.map(r => r.id), ['r1']);
  const drawn = await drawRun(live, live.runs[0], new Map());
  assert.deepEqual(drawn.errors, []);
  assert.deepEqual(drawn.events, replies['/api/workflows/runs/r1'].events);
  assert.deepEqual(drawn.definition, workflow);
  assert.deepEqual(requests, ['/api/health', ...Object.keys(replies)]);
});
