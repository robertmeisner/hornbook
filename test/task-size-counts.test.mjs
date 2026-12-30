// DH-1791: `sizes --counts <file>` keeps the delivered counts of each verified range, so a later report diffs only new
// ranges, and hb's cost record keeps them in delivered-counts.json in its state folder.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import * as archon from '../src/run-costs.mjs';
import { statePath } from '../src/names.mjs';
import { fixtures, run, tmp } from './backlog-helpers.mjs';

const RANGE = /^[0-9a-f]{40}\.\.[0-9a-f]{40}$/;
// The `git diff` starts a GIT_TRACE file recorded.
const diffs = (trace) => (fs.existsSync(trace) ? fs.readFileSync(trace, 'utf8').split('\n').filter((l) => /trace: built-in: git diff /.test(l)).length : 0);
// `sizes --json` with the extra arguments; with a trace file each git start is written to it.
function sizes(project, extra = [], trace) {
  const res = run(project, ['sizes', '--json', ...extra], { env: trace ? { GIT_TRACE: trace } : {} });
  assert.equal(res.status, 0, res.stderr);
  return res.stdout;
}
const delivered = (plain) => { const [t] = JSON.parse(plain).tasks; return { files: t.files, lines: t.lines }; };
const stored = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));

test('a repeated size report reuses its counts: the second call starts no git diff and both print the plain report', () => {
  const p = fixtures.at('DONE');
  const plain = sizes(p.project);
  const dir = tmp();
  const file = path.join(dir, 'counts.json');
  const [first, second] = [path.join(dir, 'first.trace'), path.join(dir, 'second.trace')];
  assert.equal(sizes(p.project, ['--counts', file], first), plain);
  assert.equal(diffs(first), 1);
  assert.equal(sizes(p.project, ['--counts', file], second), plain);
  assert.equal(diffs(second), 0);
});

test('a counts file that lacks the range, is not JSON or holds a damaged entry gives the plain report and then holds the range', () => {
  const p = fixtures.at('DONE');
  const plain = sizes(p.project);
  const dir = tmp();
  const file = path.join(dir, 'counts.json');
  const other = { files: 9, lines: { code: 9, tests: 9, docs: 9 } };

  fs.writeFileSync(file, JSON.stringify({ 'a..b': other }));
  assert.equal(sizes(p.project, ['--counts', file]), plain);
  const learned = stored(file);
  const key = Object.keys(learned).find((k) => RANGE.test(k));
  assert.deepEqual(learned, { 'a..b': other, [key]: delivered(plain) });

  fs.writeFileSync(file, '{"torn');
  assert.equal(sizes(p.project, ['--counts', file]), plain);
  assert.deepEqual(stored(file), { [key]: delivered(plain) });

  // A damaged entry under the range is counted again, as if absent.
  fs.writeFileSync(file, JSON.stringify({ [key]: { files: 'x', lines: null } }));
  const trace = path.join(dir, 'damaged.trace');
  assert.equal(sizes(p.project, ['--counts', file], trace), plain);
  assert.equal(diffs(trace), 1);
  assert.deepEqual(stored(file), { [key]: delivered(plain) });
  assert.deepEqual(fs.readdirSync(dir).filter((f) => f.endsWith('.tmp')), []);
});

test('hb keeps the counts across checks: the cost record\'s size read stores the finished task\'s range in the state folder', () => {
  assert.equal(typeof archon.taskSizes, 'function');
  const p = fixtures.at('DONE');
  const plain = sizes(p.project);
  assert.deepEqual(archon.taskSizes(p.project), JSON.parse(plain));
  const counts = stored(statePath(p.project, 'delivered-counts.json'));
  const keys = Object.keys(counts);
  assert.equal(keys.length, 1);
  assert.match(keys[0], RANGE);
  assert.deepEqual(counts[keys[0]], delivered(plain));
});
