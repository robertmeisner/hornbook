import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { printDoctor } from '../src/doctor.mjs';
import { keyWarning, noteWarnings } from '../src/doctor-warnings.mjs';
import { HARNESS_GITIGNORE } from '../src/util.mjs';

// DH-2419: hb doctor marks the warnings that were not there at its last plain run. Every case runs in-process
// against a scratch state folder under TEST_TMP with an injected clock; nothing reads the person's own project.
const T = '2026-12-18T09:30:00.000Z';
const NOW = new Date('2026-12-19T10:00:00.000Z');
const clock = () => NOW;
const PLAIN = {};

let n = 0;
function project(record) {
  const dir = path.join(TEST_TMP, `dnw-${++n}`);
  fs.mkdirSync(path.join(dir, '.hornbook'), { recursive: true });
  if (record !== undefined) fs.writeFileSync(path.join(dir, '.hornbook/doctor-warnings.json'), record);
  return dir;
}
const recordFile = (dir) => path.join(dir, '.hornbook/doctor-warnings.json');

// The least report printDoctor prints; doctor's own report carries much more, none of it about warnings.
const report = (warnings) => ({
  project: 'p', spend: { unavailable: 'none' }, backlog: { state: 'missing' }, components: [], drift: [],
  claimReleases: { guidance: 'claims', state: 'ok', claims: [] }, warnings: [...warnings],
});
function printed(r) {
  const lines = [];
  const log = console.log;
  console.log = (...a) => lines.push(a.join(' '));
  try { printDoctor(r); } finally { console.log = log; }
  return lines;
}

test('marks only the new warning', () => {
  const dir = project(JSON.stringify({ at: T, warnings: ['A'] }));
  const r = report(['A', 'B']);
  assert.equal(noteWarnings(dir, r, { env: PLAIN, now: clock }), null);
  const lines = printed(r);
  assert.ok(lines.includes('warn  (new) B'), lines.join('\n'));
  assert.ok(lines.includes('warn  A'), lines.join('\n'));
  assert.ok(!lines.includes('warn  (new) A'), lines.join('\n'));
  const summary = lines.filter((l) => l.startsWith('warnings since the last check'));
  assert.equal(summary.length, 1, lines.join('\n'));
  assert.ok(summary[0].includes(T) && summary[0].includes('1 new') && summary[0].includes('0 gone'), summary[0]);
  // The summary line comes before the warn lines, and the gone count follows the record.
  assert.ok(lines.indexOf(summary[0]) < lines.indexOf('warn  A'));
  assert.deepEqual(JSON.parse(fs.readFileSync(recordFile(dir), 'utf8')), { at: NOW.toISOString(), warnings: ['A', 'B'], keys: ['A', 'B'] });
  const next = report(['B']);
  noteWarnings(dir, next, { env: PLAIN, now: clock });
  assert.deepEqual(next.warningsSince, { at: NOW.toISOString(), new: [], gone: 1, reason: null });
});

test('first run and unreadable record', () => {
  for (const [record, reason, says] of [[undefined, 'none', /no earlier record/], ['{not json', 'unreadable', /unreadable/]]) {
    const dir = project(record);
    const r = report(['A', 'B']);
    assert.equal(noteWarnings(dir, r, { env: PLAIN, now: clock }), null);
    assert.equal(r.warningsSince.reason, reason);
    const lines = printed(r);
    assert.ok(!lines.some((l) => l.includes('(new)')), lines.join('\n'));
    const summary = lines.filter((l) => l.startsWith('warnings since the last check'));
    assert.equal(summary.length, 1, lines.join('\n'));
    assert.match(summary[0], says);
    assert.deepEqual(JSON.parse(fs.readFileSync(recordFile(dir), 'utf8')), { at: NOW.toISOString(), warnings: ['A', 'B'], keys: ['A', 'B'] });
  }
  // A run with no warnings still records the empty list, so the next run counts the gone ones.
  const dir = project(JSON.stringify({ at: T, warnings: ['A'] }));
  noteWarnings(dir, report([]), { env: PLAIN, now: clock });
  assert.deepEqual(JSON.parse(fs.readFileSync(recordFile(dir), 'utf8')), { at: NOW.toISOString(), warnings: [], keys: [] });
});

test('json and workflow runs do not write', () => {
  const before = JSON.stringify({ at: T, warnings: ['A'] });
  const dir = project(before);
  const r = report(['A', 'B']);
  assert.equal(noteWarnings(dir, r, { json: true, env: PLAIN, now: clock }), null);
  const out = JSON.parse(JSON.stringify(r));
  assert.deepEqual(out.warnings, ['A', 'B']);
  assert.deepEqual(out.warningsSince, { at: T, new: ['B'], gone: 0, reason: null });
  assert.equal(fs.readFileSync(recordFile(dir), 'utf8'), before);
  const step = report(['A', 'B']);
  assert.equal(noteWarnings(dir, step, { env: { HB_READONLY: '1' }, now: clock }), null);
  assert.deepEqual(step.warningsSince.new, ['B']);
  assert.equal(fs.readFileSync(recordFile(dir), 'utf8'), before);
  // A record that cannot be written leaves the report as it is and returns the reason for the one line doctor prints.
  const blocked = project();
  fs.mkdirSync(recordFile(blocked));
  const w = report(['A']);
  const reason = noteWarnings(blocked, w, { env: PLAIN, now: clock });
  assert.equal(typeof reason, 'string');
  assert.deepEqual(w.warnings, ['A']);
});

test('record is gitignored', () => {
  assert.ok(HARNESS_GITIGNORE.split('\n').includes('doctor-warnings.json'), HARNESS_GITIGNORE);
});

test('plain doctor in a linked worktree', async (t) => {
  const main = project();
  const dir = path.join(TEST_TMP, 'linked');
  const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true }).trim();
  const ignore = '.hornbook/.gitignore';
  git(main, 'init', '-q');
  fs.writeFileSync(path.join(main, ignore), HARNESS_GITIGNORE.replace('doctor-warnings.json\n', ''));
  git(main, 'add', ignore);
  git(main, 'commit', '-qm', 'older installation');
  git(main, 'worktree', 'add', '-q', '--detach', dir);
  const plain = (r) => assert.equal(noteWarnings(dir, r, { env: PLAIN, now: clock }), null);

  await t.test('older ignore rules leave status clean', () => {
    const status = () => git(dir, 'status', '--porcelain', '--untracked-files=all');
    const before = status();
    plain(report(['A']));
    assert.equal(status(), before);
    assert.ok(!fs.existsSync(recordFile(dir)));
  });

  fs.writeFileSync(path.join(dir, ignore), HARNESS_GITIGNORE);
  await t.test('current rules remember the first report', () => {
    plain(report(['A']));
    const next = report(['B']);
    plain(next);
    assert.deepEqual(next.warningsSince, { at: NOW.toISOString(), new: ['B'], gone: 1, reason: null });
  });

  for (const scenario of ['tracked record', 'broken Git link']) {
    await t.test(scenario, () => {
      const seed = JSON.stringify({ at: T, warnings: ['A'] });
      fs.writeFileSync(recordFile(dir), seed);
      if (scenario === 'tracked record') git(dir, 'add', '-f', '.hornbook/doctor-warnings.json');
      else {
        // Windows rejects create and truncate flags on hidden Git pointers.
        const fd = fs.openSync(path.join(dir, '.git'), 'r+');
        try {
          fs.ftruncateSync(fd, 0);
          fs.writeFileSync(fd, 'gitdir: missing\n');
        } finally {
          fs.closeSync(fd);
        }
      }
      const r = report(['B']);
      plain(r);
      assert.deepEqual(r.warningsSince, { at: T, new: ['B'], gone: 1, reason: null });
      assert.equal(fs.readFileSync(recordFile(dir), 'utf8'), seed);
    });
  }
});

// DH-2426: a warning keyed by its subject is new only when its subject is; its numbers or detail may change.
test('a warning whose subject stays is not new when its numbers or detail change', () => {
  const load = (avg) => `load: the 15-minute load average is ${avg} on 8 cores while 1 run is running or paused`;
  const app = (p, detail) => `app worktree: ${p} (main): behind origin/main by 2 commit(s), ${detail}`;
  const unknown = 'changes unknown (status time limit reached)', dirty = 'with uncommitted changes; bring it up to date';
  // Built the way doctor adds these two warnings, each with its kind and subject as key.
  const keyed = (warnings, keys) => { const r = report([]); warnings.forEach((w, i) => keyWarning(r, w, keys[i])); return r; };
  const before = keyed([load(9.1), app('/w/a', unknown)], ['load', 'app worktree: /w/a']);
  const dir = project(JSON.stringify({ at: T, warnings: before.warnings, keys: ['load', 'app worktree: /w/a'] }));
  const r = keyed([load(12.4), app('/w/a', dirty), app('/w/b', unknown)], ['load', 'app worktree: /w/a', 'app worktree: /w/b']);
  noteWarnings(dir, r, { env: PLAIN, now: clock });
  assert.deepEqual(r.warningsSince, { at: T, new: [app('/w/b', unknown)], gone: 0, reason: null });
  assert.deepEqual(JSON.parse(fs.readFileSync(recordFile(dir), 'utf8')).keys, ['load', 'app worktree: /w/a', 'app worktree: /w/b']);
  // An older record without keys is read by text, as before.
  const old = project(JSON.stringify({ at: T, warnings: before.warnings }));
  const again = keyed([load(9.1), app('/w/a', dirty)], ['load', 'app worktree: /w/a']);
  noteWarnings(old, again, { env: PLAIN, now: clock });
  assert.deepEqual(again.warningsSince, { at: T, new: [app('/w/a', dirty)], gone: 1, reason: null });
});
