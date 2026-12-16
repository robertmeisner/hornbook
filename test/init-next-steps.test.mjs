// hb init's next steps fit what it did, and every printed `next:` step is in its JSON nextSteps (DH-2228, issue 261).
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';

const HB = path.resolve(import.meta.dirname, '..', 'bin', 'hb.mjs');
const dir = fs.mkdtempSync(path.join(TEST_TMP, 'hb-init-steps-'));
spawnSync('git', ['init', '-q', '-b', 'main'], { cwd: dir, windowsHide: true });

function init() {
  const r = spawnSync(process.execPath, [HB, 'init', '--as', 'claude:setup', '--project', dir], { encoding: 'utf8', env: { ...process.env, HB_HOME: path.join(dir, '.home') }, windowsHide: true });
  assert.equal(r.status, 0, `status ${r.status}\nstdout: ${r.stdout}\nstderr: ${r.stderr}`);
  let json;
  try { json = JSON.parse(r.stdout); } catch { assert.fail(`stdout is not JSON (status ${r.status})\nstdout: ${r.stdout}\nstderr: ${r.stderr}`); }
  return { json, stderr: r.stderr, next: r.stderr.split('\n').filter((l) => l.startsWith('next: ')).map((l) => l.slice('next: '.length)) };
}

function assertPrintedInJson({ json, next }) {
  assert.ok(next.length > 0);
  const steps = json.nextSteps.map((i) => i.step);
  for (const line of next) assert.ok(steps.includes(line), `printed next step missing from nextSteps: ${line}`);
}

// The first run creates the manifest; the cases after it run on the existing one.
const created = init();
const again = init();

test('new project: printed next steps are in nextSteps', () => {
  assert.equal(created.json.manifest, 'created');
  assertPrintedInJson(created);
});

test('existing manifest: no step about what init wrote or picked', () => {
  assert.equal(again.json.manifest, 'exists');
  for (const line of again.stderr.split('\n')) assert.doesNotMatch(line, /hb init wrote|hb init picked/);
});

test('existing manifest: printed next steps are in nextSteps', () => {
  assertPrintedInJson(again);
  assert.ok(again.json.nextSteps.some((i) => i.step.startsWith('hb apply --as <host>:<name>')));
});
