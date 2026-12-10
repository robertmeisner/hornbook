// DH-1702: hb run --check of an ended run with no provenance.json reports the verdict runs.jsonl already holds for it,
// exits 0 and records nothing new, so the pump reads it as recorded; with no settled line the refusal stands.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { deliverProject } from './deliver-fixture.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const R = '00000000-0000-4000-8000-000000001702';

// A project whose fake Archon reports R as a failed conflict run that never wrote its provenance (no artifacts folder).
function project() {
  const { project: p, root, home } = deliverProject();
  const detail = {
    id: R, workflow_name: 'hornbook-conflict', status: 'failed', user_message: 'Backlog task DH-1 (version x): Task',
    transcript_path: `${root.replaceAll('\\', '/')}/arch/logs/${R}.jsonl`, runs: [], events: [], nodes: [], metadata: { error: 'provenance node failed' },
  };
  const fixture = path.join(root, 'detail.json');
  fs.writeFileSync(fixture, JSON.stringify(detail));
  const shim = path.join(root, 'archon-shim.cjs');
  fs.writeFileSync(shim, `if (/[\\\\/]tools[\\\\/]archon[\\\\/]/.test(process.execPath)) { const fs = require('fs');
    process.stdout.write(require('path').basename(process.argv[1] ?? '') === 'project' ? '{"projects":[]}' : fs.readFileSync(${JSON.stringify(fixture)}, 'utf8')); process.exit(0); }`);
  const env = { ...process.env, HB_HOME: home, HB_ACTOR: '', NODE_OPTIONS: `--require="${shim.replaceAll('\\', '/')}"` };
  const check = () => {
    const r = spawnSync(process.execPath, [path.join(ROOT, 'bin/hb.mjs'), 'run', '--check', R, '--as', 'claude:coord', '--json', '--project', p], { encoding: 'utf8', env, windowsHide: true });
    return { ...r, text: `${r.stdout}${r.stderr}` };
  };
  const journal = path.join(p, '.harness/runs.jsonl');
  const lines = () => (fs.existsSync(journal) ? fs.readFileSync(journal, 'utf8').split('\n').filter(Boolean).length : 0);
  const settle = () => fs.appendFileSync(journal, `${JSON.stringify({ run: R, workflow: detail.workflow_name, verdict: 'blocked', by: 'claude:coord', at: '2026-12-08T10:00:00Z' })}\n`);
  return { check, lines, settle };
}

test('check of a run with no provenance reports its recorded verdict and status, exits 0 and records nothing', () => {
  const { check, lines, settle } = project();
  settle();
  const before = lines();
  const r = check();
  assert.equal(r.status, 0, r.text);
  const out = JSON.parse(r.stdout);
  assert.equal(out.run, R);
  assert.equal(out.verdict, 'blocked');
  assert.equal(out.status, 'failed');
  assert.equal(out.recorded?.refused, undefined, r.stdout);
  assert.match(r.stderr, /already recorded/);
  assert.equal(lines(), before, 'no runs.jsonl line written');
});

test('check of a run with no provenance and no settled line still refuses', () => {
  const { check, lines } = project();
  const before = lines();
  const r = check();
  assert.equal(r.status, 1, r.text);
  assert.match(r.text, /has no readable provenance/);
  assert.equal(lines(), before, 'no runs.jsonl line written');
});
