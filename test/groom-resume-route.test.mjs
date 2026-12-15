// A groom round continues its reviewers' sessions only when the previous round saved every review its grill route ran;
// a reviewer that failed left no session, so the next round starts fresh instead of failing again (DH-2189).
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';

const GATE = path.resolve(import.meta.dirname, '../components/workflows/.shared/gate.mjs');
const RUN = 'run1';

function route(art, n) {
  const env = { ...process.env, NODE_OPTIONS: '', WORKFLOW_ID: RUN, ARCHON_NODE_EXECUTION: JSON.stringify({ runId: RUN, path: `resume-route-r${n}` }) };
  const res = spawnSync(process.execPath, [GATE, 'resume-route', 'art', String(n)], { cwd: path.dirname(art), env, encoding: 'utf8', windowsHide: true });
  assert.equal(res.status, 0, res.stderr);
  return res.stdout.trim();
}
// A gate folder whose rounds saved the named files, e.g. { 1: ['grill-structure.json'] }.
function rounds(saved) {
  const art = path.join(fs.mkdtempSync(path.join(TEST_TMP, 'hb-resume-')), 'art');
  for (const [n, files] of Object.entries(saved)) {
    fs.mkdirSync(path.join(art, 'rounds', n), { recursive: true });
    for (const f of files) fs.writeFileSync(path.join(art, 'rounds', n, f), f === 'grill-route.json' ? '{"route":"combined"}' : '{"findings":[]}');
  }
  return art;
}
const PAIR = ['grill-structure.json', 'grill-risk.json'];

test('a round whose reviewer saved no review sends the next round fresh, and the round after a fresh one too', () => {
  const failed = rounds({ 1: ['grill-risk.json'] });
  assert.equal(route(failed, 2), 'fresh');
  fs.mkdirSync(path.join(failed, 'rounds/2'), { recursive: true });
  for (const f of PAIR) fs.writeFileSync(path.join(failed, 'rounds/2', f), '{"findings":[]}');
  assert.equal(route(failed, 3), 'fresh');
  // A pair round missing only grill-risk, and a combined round missing grill-structure.
  assert.equal(route(rounds({ 1: ['grill-structure.json'] }), 2), 'fresh');
  assert.equal(route(rounds({ 1: ['grill-route.json'] }), 2), 'fresh');
  // A round 2 that resumed but whose reviewer then failed sends round 3 fresh.
  assert.equal(route(rounds({ 1: PAIR, 2: ['grill-structure.json'] }), 3), 'fresh');
});

test('a round whose reviewers saved their reviews is continued, and a refused draft still starts fresh', () => {
  const pair = rounds({ 1: PAIR, 2: PAIR });
  assert.equal(route(pair, 2), 'resume');
  assert.equal(route(pair, 3), 'resume');
  assert.equal(route(rounds({ 1: ['grill-route.json', 'grill-structure.json'] }), 2), 'resume');
  fs.mkdirSync(path.join(pair, 'refusals'));
  fs.writeFileSync(path.join(pair, 'refusals/2.txt'), 'GATE FAILED: x\n');
  assert.equal(route(pair, 3), 'fresh');
});
