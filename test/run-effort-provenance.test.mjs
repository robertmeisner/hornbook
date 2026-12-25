// DH-2274: the provenance gate records the effort the run really started with (HB_RUN_EFFORT, set by hb's launch), where
// it came from, and the release default beside it.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';

const gate = path.resolve(import.meta.dirname, '../components/workflows/.shared/gate.mjs');

// A project with the release identity (effort low), the matching active release and the workflow file the gate hashes.
const project = fs.mkdtempSync(path.join(TEST_TMP, 'project-'));
spawnSync('git', ['init', '-q', '-b', 'main', project], { windowsHide: true });
const write = (rel, data) => { fs.mkdirSync(path.dirname(path.join(project, rel)), { recursive: true }); fs.writeFileSync(path.join(project, rel), data); };
write('.archon/workflows/hornbook/.shared/identity.json', JSON.stringify({ release: 'rel-test', lockFingerprint: 'lf-test', provider: 'codex', model: 'm', effort: 'low' }));
write('.hornbook/active.json', JSON.stringify({ release: 'rel-test', lockFingerprint: 'lf-test', builder: { version: 'test' } }));
write('.archon/workflows/hornbook/w/w.yaml', 'name: w\nnodes: []\n');

function provenance(effort) {
  const out = fs.mkdtempSync(path.join(TEST_TMP, 'out-'));
  const env = { ...process.env };
  delete env.HB_RUN_EFFORT;
  if (effort !== undefined) env.HB_RUN_EFFORT = effort;
  const r = spawnSync(process.execPath, [gate, 'provenance', out, 'run-1', 'w', 'a message'], { cwd: project, env, encoding: 'utf8', windowsHide: true });
  const file = path.join(out, 'provenance.json');
  return { r, record: fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null };
}

const efforts = (record) => ({ effort: record.effort, effortSource: record.effortSource, releaseEffort: record.releaseEffort });

test('a profiled run records its effective effort', () => {
  const { r, record } = provenance('medium (profile build)');
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(efforts(record), { effort: 'medium', effortSource: 'profile build', releaseEffort: 'low' });
});

test('a run the economy pump started lower records economy as the source', () => {
  const { r, record } = provenance('medium (economy)');
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(efforts(record), { effort: 'medium', effortSource: 'economy', releaseEffort: 'low' });
});

test('without HB_RUN_EFFORT the record names the manifest effort', () => {
  const { r, record } = provenance(undefined);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(efforts(record), { effort: 'low', effortSource: 'manifest', releaseEffort: 'low' });
});

test('a malformed HB_RUN_EFFORT is refused', () => {
  const { r, record } = provenance('medium');
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /GATE FAILED: .*HB_RUN_EFFORT.*"medium"/);
  assert.equal(record, null);
});
