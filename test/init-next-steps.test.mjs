// hb init's next steps fit what it did, and every printed `next:` step is in its JSON nextSteps (DH-2228, issue 261).
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { initNextSteps } from '../src/init-next-steps.mjs';
import { TEST_TMP } from './temp-root.mjs';

const HB = path.resolve(import.meta.dirname, '..', 'bin', 'hb.mjs');
const dir = fs.mkdtempSync(path.join(TEST_TMP, 'hb-init-steps-'));
spawnSync('git', ['init', '-q', '-b', 'main'], { cwd: dir, windowsHide: true });

function init(at = dir) {
  const r = spawnSync(process.execPath, [HB, 'init', '--json', '--as', 'claude:setup', '--project', at], { encoding: 'utf8', env: { ...process.env, HB_HOME: path.join(at, '.home') }, windowsHide: true });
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

test('no checks found: the first step says what hb apply needs', () => {
  assert.deepEqual(created.json.checks, {});
  assert.equal(created.next[0], 'hb init found no checks, and finished work cannot land without a check: before hb apply, add a check to "checks" in hornbook.json (for texts a link check is enough; guide: A link check for texts), for example "checks": { "test": "<command>" }. Only a project that is judged elsewhere writes "checks": "none"');
  // A project with a found check keeps the step that asks to check it.
  const found = fs.mkdtempSync(path.join(TEST_TMP, 'hb-init-found-'));
  spawnSync('git', ['init', '-q', '-b', 'main'], { cwd: found, windowsHide: true });
  fs.writeFileSync(path.join(found, 'package.json'), JSON.stringify({ scripts: { test: 'node --test' } }));
  assert.equal(init(found).next[0], 'check the checks hb init wrote into hornbook.json: the commands that test this project');
});

test('existing manifest: no step about what init wrote or picked', () => {
  assert.equal(again.json.manifest, 'exists');
  for (const line of again.stderr.split('\n')) assert.doesNotMatch(line, /hb init wrote|hb init picked/);
});

test('existing manifest: printed next steps are in nextSteps', () => {
  assertPrintedInJson(again);
  assert.ok(again.json.nextSteps.some((i) => i.step.startsWith('hb apply --as <host>:<name>')));
});

test('a private route adds its step first, before hb apply, on an existing manifest too', () => {
  const steps = initNextSteps({ manifest: 'exists', route: { alias: 'hb-private' }, manifestFile: 'hornbook.json' });
  assert.deepEqual(steps.map((i) => i.id), ['init-route', 'init-apply']);
  assert.match(steps[0].step, /^before hb apply, push the known code tip to the private integration branch \(git push hb-private <branch>\)/);
});

test('DH-3065: without --json hb init answers in at most 12 lines that hold the file it wrote and every next step', () => {
  const at = fs.mkdtempSync(path.join(TEST_TMP, 'hb-init-short-'));
  spawnSync('git', ['init', '-q', '-b', 'main'], { cwd: at, windowsHide: true });
  const env = { ...process.env, HB_HOME: path.join(at, '.home') };
  const r = spawnSync(process.execPath, [HB, 'init', '--as', 'claude:setup', '--project', at], { encoding: 'utf8', env, windowsHide: true });
  assert.equal(r.status, 0, r.stderr);
  const said = r.stdout + r.stderr, lines = said.trimEnd().split(/\r?\n/);
  assert.ok(lines.length <= 12, `${lines.length} lines\n${said}`);
  assert.match(lines[0], /^hb init: .*hornbook\.json/);
  assert.doesNotMatch(said, /^[{}]/m, 'no JSON document');
  // The same answers for scripts: a second run of the same project has the same steps apart from what the first one wrote.
  for (const step of init(at).json.nextSteps) assert.ok(said.includes(step.step), `the short form leaves out: ${step.step}\n${said}`);
});
