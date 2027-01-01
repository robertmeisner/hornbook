import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { advance, git, makeReady, refine, setup, sharedSnapshot, stageOf, task, tmp, writeJsonFile } from './backlog-helpers.mjs';
import { laneCheck, laneLand, lanePrep, laneStatus } from '../src/lane.mjs';
import { sealRelease } from './release-fixture.mjs';
import { setAside } from './rewind.mjs';

const COORD = 'claude:coord';
const PARAGRAPH = 'This paragraph is kept on one long line, the way the guide keeps its paragraphs, so two tasks that each change a few words of it conflict line by line although their changes never touch the same words.';
const BOTH = PARAGRAPH.replace('one long line', 'one very long line').replace('never touch', 'do not touch');

// DH-1 and DH-2 at VERIFY for main. Each adds a file of its own; with `file`, each instead changes other words of the
// one long line of that file. `third` adds DH-3; `third: 'edits'` has it change other words of that line too. `mark` has
// DH-2's change bring a conflict marker into the line. `adds` maps a task to files ({ path: text }) its branch adds
// in place of its src/dh-N/DH-N.txt, so the fixture check passes there only with FAKE_CHECK_PASS. `lock` is the text of a
// harness.lock.json the fixture commit holds, so every task branch is cut from it (DH-1901). `base` maps more files the
// fixture commit holds ({ path: text }), so a task's `adds` can change one (DH-2184). `side`: DH-2 integrates into that branch.
function build({ file = null, second = COORD, third = false, mark = false, adds = {}, lock = null, base = {}, side = null } = {}) {
  const p = setup(third ? 3 : 2);
  const { project } = p;
  if (second !== COORD) refine(project, 'DH-2', COORD, { coordinator: second });
  if (side) refine(project, 'DH-2', COORD, { integration: side });
  const rel = path.join(project, '.harness/releases/test');
  fs.mkdirSync(path.join(rel, 'archon/hornbook/.shared'), { recursive: true });
  // The check passes only where both tasks' changes exist, so it proves it ran on the head of the batch.
  fs.writeFileSync(path.join(rel, 'check.cjs'), `const fs = require('fs');
fs.appendFileSync(process.env.LANE_CHECK_COUNTER, 'x');
const both = ${file ? `fs.readFileSync(${JSON.stringify(file)}, 'utf8').includes(${JSON.stringify(BOTH)})` : "fs.existsSync('src/dh-1/DH-1.txt') && fs.existsSync('src/dh-2/DH-2.txt')"};
if (process.env.FAKE_CHECK_FAIL) console.log('not ok 1 - ' + process.env.FAKE_CHECK_FAIL);
// FAKE_CHECK_PASS=first passes only where the second task's file is absent: on the merge of the first task alone.
const pass = process.env.FAKE_CHECK_PASS === 'first' ? !fs.existsSync('src/dh-2/DH-2.txt') : both || !!process.env.FAKE_CHECK_PASS;
process.exit(pass && !process.env.FAKE_CHECK_FAIL ? 0 : 3);
`);
  fs.writeFileSync(path.join(rel, 'archon/hornbook/.shared/checks.json'), JSON.stringify({ test: `"${process.execPath.replaceAll('\\', '/')}" "${path.join(rel, 'check.cjs').replaceAll('\\', '/')}"` }));
  fs.writeFileSync(path.join(rel, 'archon/hornbook/.shared/check-limit.json'), JSON.stringify({ seconds: 300 }));
  fs.writeFileSync(path.join(project, '.harness/active.json'), JSON.stringify({ release: 'test' }));
  fs.writeFileSync(path.join(project, 'harness.json'), `${JSON.stringify({ name: 'fixture', integration: { allow: [{ target: 'main', actors: [COORD] }] } }, null, 2)}\n`);
  const files = new Set(['guide.md', 'app.mjs', file].filter(Boolean));
  for (const f of files) fs.writeFileSync(path.join(project, f), `# Guide\n\n${PARAGRAPH}\n`);
  if (lock !== null) fs.writeFileSync(path.join(project, 'harness.lock.json'), lock);
  for (const [f, text] of Object.entries(base)) {
    fs.mkdirSync(path.dirname(path.join(project, f)), { recursive: true });
    fs.writeFileSync(path.join(project, f), text);
  }
  git(project, 'add', 'harness.json', ...files, ...Object.keys(base), ...(lock === null ? [] : ['harness.lock.json']));
  git(project, 'commit', '-qm', 'fixture');
  git(project, 'push', '-q', 'origin', 'main');
  if (side) git(project, 'push', '-q', 'origin', `main:refs/heads/${side}`);
  const edits = { 'DH-1': ['one long line', 'one very long line'], 'DH-2': ['never touch', mark ? 'do not touch <<<<<<< ours' : 'do not touch'], ...(third === 'edits' ? { 'DH-3': ['the way the guide', 'as the guide'] } : {}) };
  for (const [id, actor, coordinator] of [['DH-1', 'codex:w1', COORD], ['DH-2', 'codex:w2', second], ...(third ? [['DH-3', 'codex:w3', COORD]] : [])]) {
    if (coordinator === COORD) makeReady(project, id);
    else {
      // makeReady, with the adjudication by the task's own coordinator.
      const t = tmp();
      task(project, ['record', id, 'grill', '--file', writeJsonFile(t, 'g.json', { findings: [{ id: 'F1', severity: 'should', text: 'tighten' }] })], { as: 'claude:reviewer', env: { HB_SESSION: 's-rev' } });
      const grill = task(project, ['history', '--task', id, '--json']).history.find((r) => r.type === 'grill').receipt;
      task(project, ['record', id, 'adjudication', '--file', writeJsonFile(t, 'a.json', { subject: 'task', dispositions: [{ receipt: grill, finding: 'F1', disposition: 'accepted', note: 'no change needed' }] })], { as: coordinator });
      task(project, ['ready', id, '--channel', 'chat: "Publish READY"'], { as: 'human:robert' });
    }
    task(project, ['claim', id], { as: actor });
    if (file && edits[id]) {
      git(project, 'fetch', '-q', 'origin');
      git(project, 'checkout', '-q', '-B', `work-${id}`, `origin/hb/task/${id}`);
      fs.writeFileSync(path.join(project, file), `# Guide\n\n${PARAGRAPH.replace(...edits[id])}\n`);
      git(project, 'commit', '-qam', `${id} changes ${file}`);
      git(project, 'push', '-q', 'origin', `HEAD:refs/heads/hb/task/${id}`);
    }
    if (adds[id]) {
      git(project, 'fetch', '-q', 'origin');
      git(project, 'checkout', '-q', '-B', `work-${id}`, `origin/hb/task/${id}`);
      for (const [f, text] of Object.entries(adds[id])) {
        fs.mkdirSync(path.dirname(path.join(project, f)), { recursive: true });
        fs.writeFileSync(path.join(project, f), text);
      }
      git(project, 'add', ...Object.keys(adds[id]));
      git(project, 'commit', '-qm', `${id} adds ${Object.keys(adds[id]).join(' ')}`);
      git(project, 'push', '-q', 'origin', `HEAD:refs/heads/hb/task/${id}`);
    }
    advance(project, id, 'VERIFY');
  }
  git(project, 'checkout', '-q', 'main');
  return p;
}
// A copy of the built state for each test; the check counts its runs in a file of that copy. The state is a shared
// template: built once for the machine and copied per case, so a later test file or run does not pay its build again.
// This file's own hash is in the key, so a change to the builder is never read from an older template.
const LANE_FIXTURE_KEY = createHash('sha256').update(fs.readFileSync(new URL(import.meta.url))).digest('hex').slice(0, 12);
function fixture(opts = {}) {
  // Long options (a lock's text) are named by their hash, so the template's folder name stays within the file name limit.
  const named = JSON.stringify(opts);
  const p = sharedSnapshot(`lane ${LANE_FIXTURE_KEY} ${named.length > 120 ? createHash('sha256').update(named).digest('hex').slice(0, 16) : named}`, () => build(opts));
  // build() names the release check by absolute path, so each copy must point at its own check script, not the one in the
  // process that built the template.
  const shared = path.join(p.project, '.harness/releases/test/archon/hornbook/.shared');
  const checks = JSON.parse(fs.readFileSync(path.join(shared, 'checks.json'), 'utf8'));
  checks.test = `"${process.execPath.replaceAll('\\', '/')}" "${path.join(p.project, '.harness/releases/test/check.cjs').replaceAll('\\', '/')}"`;
  fs.writeFileSync(path.join(shared, 'checks.json'), JSON.stringify(checks));
  sealRelease(path.join(p.project, '.harness/releases/test'));
  process.env.LANE_CHECK_COUNTER = path.join(p.root, 'checks.count');
  return p;
}

const originMain = (p) => git(p.remote, 'rev-parse', 'refs/heads/main');
const checksRun = (p) => (fs.existsSync(path.join(p.root, 'checks.count')) ? fs.readFileSync(path.join(p.root, 'checks.count'), 'utf8').length : 0);
const receipts = (p, id, type) => {
  const { ledger, history } = task(p.project, ['history', '--task', id, '--json']);
  return history.filter((h) => h.type === type).map((h) => JSON.parse(git(p.project, 'show', `${ledger}:${h.receipt}`)));
};
const message = (fn) => { try { fn(); } catch (e) { return e.message; } throw new Error('expected a refusal'); };
// Everything a landing could have written outside the lane's own folder.
const untouched = (p, before) => {
  assert.equal(originMain(p), before);
  for (const id of ['DH-1', 'DH-2']) assert.deepEqual([receipts(p, id, 'verify'), receipts(p, id, 'recheck'), stageOf(p.project, id)], [[], [], 'VERIFY']);
  assert.equal(fs.existsSync(path.join(p.project, '.harness/integration/attempts')), false);
};
const prepared = (p) => {
  const prep = lanePrep(p.project, ['DH-1', 'DH-2']);
  assert.equal(prep.ok, true, prep.lines.join('\n'));
  const checked = laneCheck(p.project);
  assert.equal(checked.ok, true, checked.lines.join('\n'));
  return prep;
};

// As if the process had died right after the push: origin holds the lane head, the lane's state does not say so.
const pushedWithoutRecord = (p) => {
  process.env.HB_TEST_LANE_FAIL = 'after-push';
  try { assert.match(message(() => laneLand(p.project, { actor: COORD })), /stopped by HB_TEST_LANE_FAIL/); } finally { delete process.env.HB_TEST_LANE_FAIL; }
  assert.equal(laneStatus(p.project).pushed, null);
};

// DH-3005: the variables a rewound lane needs again.
const LANE_ENV = ['LANE_CHECK_COUNTER'];
// For a test file whose cases start from the same lane: its own prepared(p) and pushedWithoutRecord(p). The first call does
// the work and sets the state aside; every later one points `p` at that lane and puts it back as it was (test/rewind.mjs).
// pushedWithoutRecord(p) follows prepared(p) directly, since it puts back the push of the untouched prepared lane.
function reusedLane() {
  let lane, pushed;
  return {
    prepared(p) {
      if (lane) lane.putBack();
      else {
        const prep = prepared(p);
        lane = { p: { ...p }, prep, putBack: setAside(p, { env: LANE_ENV }) };
      }
      Object.assign(p, lane.p);
      return lane.prep;
    },
    pushedWithoutRecord(p) {
      assert.equal(p.root, lane?.p.root, 'pushedWithoutRecord(p) takes the lane that prepared(p) put back');
      if (pushed) return pushed();
      pushedWithoutRecord(p);
      pushed = setAside(p, { env: LANE_ENV });
    },
  };
}

export { LANE_ENV, reusedLane, COORD, PARAGRAPH, BOTH, fixture, originMain, checksRun, receipts, message, untouched, prepared, pushedWithoutRecord };
