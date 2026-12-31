import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { spawnSync } from 'node:child_process';
import { TEST_TMP } from './temp-root.mjs';
import { guidanceHistory } from '../src/diff.mjs';

const store = path.join(TEST_TMP, 'releases');
const files = ['skills/hb-guide/SKILL.md', 'skills/hb-delivery/coordinator-playbook.md'];
function release(id, guide, playbook, topics = {}) {
  const dir = path.join(store, id);
  for (const [name, value] of Object.entries(topics)) {
    fs.mkdirSync(path.join(dir, 'skills/hb-guide/guide'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'skills/hb-guide/guide', name), value);
  }
  for (const [name, value] of [[files[0], guide], [files[1], playbook]]) {
    const file = path.join(dir, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, value);
  }
  fs.writeFileSync(path.join(dir, 'skills/hb-guide/guide.md'), 'Full guide\\n');
  fs.mkdirSync(path.join(dir, 'archon/hornbook/.shared'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'release.json'), JSON.stringify({ id, archon: {} }));
  fs.writeFileSync(path.join(dir, 'harness.lock.json'), JSON.stringify({ components: {} }));
  fs.writeFileSync(path.join(dir, 'policy.md'), 'policy');
  return dir;
}
const a = release('r1', 'Read old guide\n', 'Old handoff\n');
const b = release('r2', 'Read updated guide\n', 'Old handoff\n');
const c = release('r3', 'Read updated guide\n', 'New handoff\n');
const history = [{ from: null, release: 'r1' }, { from: 'r1', release: 'r2' }, { from: 'r2', release: 'r3' }];

test('compares each recorded update, including changes in intermediate versions', () => {
  const result = guidanceHistory(a, c, history);
  assert.equal(result.complete, false);
  assert.match(result.note, /unverified.*rebuilt/i);
  assert.deepEqual(result.changes.map(({ from, to }) => [from, to]), [['r1', 'r2'], ['r2', 'r3']]);
  assert.deepEqual(result.changes[0].documents[0].added, ['Read updated guide']);
  assert.deepEqual(result.changes[1].documents[2].added, ['New handoff']);
});

test('topic files of the guide are compared after the three documents: held by both, or by one release only', () => {
  const t1 = release('t1', 'Guide\n', 'Handoff\n', { 'both.md': 'keep\nold line\n', 'gone.md': 'x\ny\n' });
  const t2 = release('t2', 'Guide\n', 'Handoff\n', { 'both.md': 'keep\nnew line\n', 'new.md': 'p\nq\n' });
  const docs = guidanceHistory(t1, t2, [{ from: null, release: 't1' }, { from: 't1', release: 't2' }]).changes[0].documents;
  assert.deepEqual(docs.map((d) => d.file.replace('skills/hb-guide/guide/', 'topic ')), ['skills/hb-guide/SKILL.md', 'skills/hb-guide/guide.md', 'skills/hb-delivery/coordinator-playbook.md', 'topic both.md', 'topic gone.md', 'topic new.md']);
  assert.deepEqual(docs.slice(3).map((d) => [d.available, d.removed, d.added]), [[true, ['old line'], ['new line']], [true, ['x', 'y'], []], [true, [], ['p', 'q']]]);
  // With no topic folder in either release the list is the three documents, as it was.
  const [none] = guidanceHistory(a, b, history).changes;
  assert.deepEqual([none.documents.length, 'guidePages' in none], [3, false]);
});

test('guide pages that only one release of an update holds at all are one line with their number, without their text', () => {
  const pages = { 'one.md': 'page text\n', 'two.md': 'page text\n' };
  const p1 = release('p1', 'Guide\n', 'Handoff\n', pages);
  release('p2', 'Guide\n', 'Handoff\n');
  const p3 = release('p3', 'Guide\n', 'Handoff\n', pages);
  const project = path.join(TEST_TMP, 'project-pages');
  fs.mkdirSync(path.join(project, '.harness'), { recursive: true });
  fs.writeFileSync(path.join(project, '.harness/active.json'), JSON.stringify({ release: 'p3', history: [{ from: null, release: 'p1' }, { from: 'p1', release: 'p2' }, { from: 'p2', release: 'p3' }] }));
  const diff = (...args) => {
    const result = spawnSync(process.execPath, ['bin/hb.mjs', 'diff', p1, p3, ...args, '--project', project], { encoding: 'utf8', windowsHide: true });
    assert.equal(result.status, 0, result.stderr);
    assert.doesNotMatch(result.stdout, /page text/);
    return result.stdout;
  };
  assert.deepEqual(diff().split('\n').filter((line) => /guide pages|hb-guide\/guide\//.test(line)), [
    '    guide pages: 2 removed, p2 holds none; hb guide <page> prints each',
    '    guide pages: 2 added, p2 holds none; hb guide <page> prints each',
  ]);
  const { changes } = JSON.parse(diff('--json')).guidance;
  assert.deepEqual(changes.map((change) => change.guidePages), [{ removed: 2, added: 0 }, { removed: 0, added: 2 }]);
  assert.deepEqual(changes.map((change) => change.documents.length), [3, 3]);
});

test('unknown, ambiguous, broken and missing history do not claim an empty delta', () => {
  assert.equal(guidanceHistory(a, c, []).complete, false);
  assert.equal(guidanceHistory(a, c, [...history, { from: 'r3', release: 'r2' }, { from: 'r2', release: 'r3' }]).complete, false);
  assert.equal(guidanceHistory(a, c, [...history, { from: 'r3', release: 'r1' }]).complete, false);
  assert.equal(guidanceHistory(a, c, [history[0], { from: 'wrong', release: 'r3' }]).complete, false);
  fs.rmSync(path.join(b, files[1]));
  const result = guidanceHistory(a, c, history);
  assert.equal(result.complete, false);
  assert.equal(result.changes[0].documents[2].available, false);
  fs.writeFileSync(path.join(b, files[1]), 'Old handoff\n');
});

test('hb diff emits recorded versioned guidance and retains existing diff data', () => {
  const project = path.join(TEST_TMP, 'project');
  fs.mkdirSync(path.join(project, '.harness'), { recursive: true });
  fs.writeFileSync(path.join(project, '.harness/active.json'), JSON.stringify({ release: 'r3', history }));
  const result = spawnSync(process.execPath, ['bin/hb.mjs', 'diff', a, c, '--json', '--project', project], { encoding: 'utf8', windowsHide: true });
  assert.equal(result.status, 0, result.stderr);
  const parsed = JSON.parse(result.stdout);
  assert.equal(parsed.guidance.complete, false);
  assert.equal(parsed.guidance.changes[0].documents[0].verified, false);
  assert.equal(parsed.guidance.changes.length, 2);
  assert.equal(parsed.policy, 'unchanged');
});


test('missing release directory gives a useful fallback', () => {
  const missing = path.join(store, 'missing');
  const result = spawnSync(process.execPath, ['bin/hb.mjs', 'diff', a, missing], { encoding: 'utf8', windowsHide: true });
  assert.notEqual(result.status, 0);
  // DH-1620: the error names the argument that is not a release and still points to the current hb guide.
  assert.ok(result.stderr.includes(missing), result.stderr);
  assert.match(result.stderr, /current hb guide/i);
});


test('a replaced old guide with unchanged release metadata is not attributed as proven history', () => {
  const file = path.join(a, files[0]);
  const meta = fs.readFileSync(path.join(a, 'release.json'), 'utf8');
  fs.writeFileSync(file, 'Later rebuilt guidance\n');
  try {
    const result = guidanceHistory(a, c, history);
    assert.equal(fs.readFileSync(path.join(a, 'release.json'), 'utf8'), meta);
    assert.equal(result.complete, false);
    assert.equal(result.changes[0].documents[0].verified, false);
    assert.match(result.note, /not proven release-time changes/i);
  } finally {
    fs.writeFileSync(file, 'Read old guide\n');
  }
});
