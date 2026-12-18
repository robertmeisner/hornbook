// DH-2333: a new script version takes the owner (`o`) and version (`v`) answers of another version's folder only when
// that folder's mark (the hash of format.mjs, state.mjs and ledger.mjs) equals its own; otherwise it asks git again.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import cp from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { syncBuiltins } from './runtime-fakes.cjs';
import { commonDir } from '../components/backlog/lib/cache.mjs';
import * as taskScript from '../components/backlog/task.mjs';
import { makeReady, run, setup, snapshot, task, tmp, writeJsonFile } from './backlog-helpers.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = path.join(HERE, '../components/backlog');
const APPOINTEE = 'claude:appointee';
const MARK_FILE = 'answers-code';
const ARGS = ['list', '--json', '--no-fetch'];
// An answer no git read gives, so finding it in the new folder shows it was taken from the sibling.
const PLANTED = { [`o:${'3'.repeat(40)}:${'4'.repeat(64)}`]: 'claude:nobody', [`v:${'3'.repeat(40)}:${'4'.repeat(64)}`]: null };

// A READY DH-1, an owner-backed wildcard appointment and then the appointee's adjudication of DH-2, so a list asks who
// owned DH-2 when the appointee acted.
const appointed = () => snapshot('point-answers-lend', () => {
  const p = setup(2);
  makeReady(p.project, 'DH-1');
  task(p.project, ['delegate', '*', '--role', 'owner', '--delegate', APPOINTEE, '--channel', 'chat: delegated'], { as: 'human:robert' });
  task(p.project, ['appoint-coordinator', '*', '--delegate', APPOINTEE, '--channel', 'chat: appointed'], { as: APPOINTEE });
  task(p.project, ['record', 'DH-2', 'adjudication', '--file', writeJsonFile(tmp(), 'a.json', { subject: 'task', dispositions: [] })], { as: APPOINTEE });
  return p;
});
const cacheRoot = (p) => path.join(commonDir(p), 'hb/cache');
const versionDir = (p) => path.join(cacheRoot(p), fs.readdirSync(cacheRoot(p)).find((d) => !/^0+$/.test(d)));
const answersOf = (dir) => JSON.parse(fs.readFileSync(path.join(dir, 'answers.json'), 'utf8'));
// A point read (ledger.mjs, pointReader) asks cat-file for `<commit>^{commit}`; no other read does.
const pointReads = (gits) => gits.filter((g) => g.input?.includes('^{commit}'));

// Runs the task script in this process; returns what it printed and the git processes it started, with their input.
function counted(project, args) {
  const gits = [];
  const original = cp.spawnSync;
  cp.spawnSync = function spawnSync(command, a, options) {
    if (command === 'git') gits.push({ args: a, input: typeof options?.input === 'string' ? options.input : options?.input?.toString() });
    return original.call(this, command, a, options);
  };
  syncBuiltins();
  let res;
  try { res = run(project, args); } finally { cp.spawnSync = original; syncBuiltins(); }
  assert.equal(res.status, 0, res.stderr);
  return { out: res.stdout, gits };
}

// The project after a first list with a cold cache: its own version folder's answers, printed output and point reads.
function warmed() {
  const { project } = appointed();
  fs.rmSync(cacheRoot(project), { recursive: true, force: true });
  const first = counted(project, ARGS);
  const own = versionDir(project);
  const answers = answersOf(own);
  assert.ok(Object.keys(answers).some((k) => k.startsWith('o:')), 'the fixture asks owner answers');
  assert.ok(pointReads(first.gits).length > 0, 'the cold list reads owners from git');
  return { project, own, answers, want: first.out };
}

// Moves the version folder aside as another script version's, with `mark` as its mark file (none when null).
function asSibling({ project, own, answers }, mark) {
  const other = path.join(cacheRoot(project), '0'.repeat(64));
  fs.renameSync(own, other);
  fs.rmSync(path.join(other, MARK_FILE), { force: true });
  if (mark !== null) fs.writeFileSync(path.join(other, MARK_FILE), mark);
  fs.writeFileSync(path.join(other, 'answers.json'), JSON.stringify({ ...answers, ...PLANTED }));
  for (const f of fs.readdirSync(other).filter((f) => f.startsWith('result-'))) fs.rmSync(path.join(other, f));
}

describe('owner and version answers lent between script versions (DH-2333)', () => {
  test('a new version whose sibling has an equal mark takes its o and v answers and starts no git process for them', () => {
    const state = warmed();
    assert.ok(fs.existsSync(path.join(state.own, MARK_FILE)), 'the version folder holds its mark');
    const mark = fs.readFileSync(path.join(state.own, MARK_FILE), 'utf8');
    assert.equal(mark.trim(), taskScript.answerMark?.(SCRIPT));
    asSibling(state, mark);
    const next = counted(state.project, ARGS);
    assert.equal(next.out, state.want);
    assert.deepEqual(pointReads(next.gits).map((g) => g.args), []);
    const kept = answersOf(versionDir(state.project));
    for (const [k, v] of Object.entries({ ...state.answers, ...PLANTED })) if (/^[ov]:/.test(k)) assert.deepEqual(kept[k], v, k);
    assert.equal(fs.readFileSync(path.join(versionDir(state.project), MARK_FILE), 'utf8'), mark);
  });

  test('a sibling with another mark or no mark file lends no o or v answer', () => {
    for (const [name, mark] of [['another mark', `${'f'.repeat(64)}\n`], ['no mark file', null]]) {
      const state = warmed();
      asSibling(state, mark);
      const next = counted(state.project, ARGS);
      assert.equal(next.out, state.want, name);
      assert.ok(pointReads(next.gits).length > 0, `${name}: owners are read from git again`);
      const kept = answersOf(versionDir(state.project));
      assert.deepEqual(Object.keys(PLANTED).filter((k) => k in kept), [], name);
    }
  });

  test('in a copy of the script folder, altering format.mjs, state.mjs or ledger.mjs changes the mark, and altering another file of the folder does not', () => {
    const answerMark = taskScript.answerMark;
    assert.equal(typeof answerMark, 'function', 'task.mjs exports answerMark');
    const copy = (change) => {
      const dir = path.join(tmp(), 'backlog');
      fs.cpSync(SCRIPT, dir, { recursive: true });
      if (change) fs.appendFileSync(path.join(dir, change), '// changed\n');
      return answerMark(dir);
    };
    const same = answerMark(SCRIPT);
    assert.match(same, /^[0-9a-f]{64}$/);
    assert.equal(copy(null), same);
    for (const f of ['lib/format.mjs', 'lib/state.mjs', 'lib/ledger.mjs']) assert.notEqual(copy(f), same, f);
    for (const f of ['task.mjs', 'lib/cache.mjs', 'lib/handover.mjs']) assert.equal(copy(f), same, f);
  });
});
