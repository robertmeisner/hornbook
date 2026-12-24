// The word-level merge of conflict blocks (src/wordmerge.mjs): what it merges, what stays a conflict, and that it
// returns the text exactly.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { gitStandIn } from './git-stand-in.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { git } from './backlog-helpers.mjs';
import { composedLines, mergeWords, wordMergeFile } from '../src/wordmerge.mjs';

test('changes to different words of one line merge', () => {
  assert.equal(mergeWords('a NEW b c d e f g\n  x\n', 'a b c d e f g\n  x\n', 'a b c d e f CHANGED\n  x\n'), 'a NEW b c d e f CHANGED\n  x\n');
  // One side removes a line of the block, the other changes a word of another line.
  assert.equal(mergeWords('one two three\n', 'one two three\nfour five six\n', 'one TWO three\nfour five six\n'), 'one TWO three\n');
});

test('changes to the same words stay a conflict', () => {
  assert.equal(mergeWords('a b OURS d e\n', 'a b c d e\n', 'a b THEIRS d e\n'), null);
  // Words next to each other are different words and merge; whether the sentence still says the right thing is the
  // reviewer's question, which is why a word-merged commit is always rechecked.
  assert.equal(mergeWords('a b OURS d e\n', 'a b c d e\n', 'a b c THEIRS e\n'), 'a b OURS THEIRS e\n');
  // One side cuts the sentence the other side extends.
  assert.equal(mergeWords('a b.\n', 'a b c d.\n', 'a b c d and more.\n'), null);
});

test('the text comes back exactly: spacing, tabs, indentation, quotes and line ends', () => {
  const base = '\tfirst  line with   odd spacing \n\n  - "quoted \\\\ text" and `code`\twith a tab\nlast line éü ✓\n';
  assert.equal(mergeWords(base, base, base), base);
  assert.equal(mergeWords(base.replace('first', 'FIRST'), base, base.replace('last', 'LAST')), base.replace('first', 'FIRST').replace('last', 'LAST'));
  assert.equal(mergeWords('', '', ''), '');
});

test('a conflicted file of a merge in progress: the disjoint block is merged in place, the overlapping block keeps its markers', () => {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'wordmerge-'));
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'config', 'user.name', 'tester');
  git(dir, 'config', 'user.email', 'tester@example.com');
  const long = 'The guide keeps a whole paragraph on one line so that two tasks often change the same line without touching the same words at all.';
  const write = (text, message) => { fs.writeFileSync(path.join(dir, 'doc.md'), text); git(dir, 'commit', '-qam', message); };
  fs.writeFileSync(path.join(dir, 'doc.md'), `# Title\n\n${long}\n\nkeep\n\nalpha beta gamma\n`);
  git(dir, 'add', 'doc.md');
  git(dir, 'commit', '-qm', 'base');
  git(dir, 'checkout', '-q', '-b', 'task');
  write(`# Title\n\n${long.replace('often', 'frequently')}\n\nkeep\n\nalpha TASK gamma\n`, 'task');
  git(dir, 'checkout', '-q', 'main');
  write(`# Title\n\n${long.replace('at all', 'at all, ever')}\n\nkeep\n\nalpha MAIN gamma\n`, 'main');
  assert.throws(() => git(dir, 'merge', '--no-ff', '-m', 'merge', 'task'));
  assert.deepEqual(wordMergeFile(dir, 'doc.md'), { merged: 1, left: 1 });
  const text = fs.readFileSync(path.join(dir, 'doc.md'), 'utf8');
  assert.ok(text.startsWith(`# Title\n\n${long.replace('often', 'frequently').replace('at all', 'at all, ever')}\n\nkeep\n\n<<<<<<< `));
  assert.match(text, /\nalpha MAIN gamma\n\|\|\|\|\|\|\| [^\n]*\nalpha beta gamma\n=======\nalpha TASK gamma\n>>>>>>> [^\n]*\n$/);
  // Resolved and committed, the reviewer's material names the line the merge composed.
  fs.writeFileSync(path.join(dir, 'doc.md'), text.replace(/<<<<<<< [\s\S]*>>>>>>> [^\n]*\n/, 'alpha TASK gamma\n'));
  git(dir, 'commit', '-qam', 'merge');
  const material = composedLines(dir, git(dir, 'rev-parse', 'HEAD'), 'doc.md');
  assert.match(material, /^--- doc\.md: 1 line\(s\) composed by the merge\n {2}line 3, /);
  assert.match(material, /ever\.\+\}/);
  assert.match(material, /\[-often-\]\{\+frequently\+\}/);
});

// A conflicted file of `main` and `task`, each changing doc.md from `base` to its text; returns the repository.
function conflicted(base, main, task, setup = () => {}) {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'wordmerge-'));
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'config', 'user.name', 'tester');
  git(dir, 'config', 'user.email', 'tester@example.com');
  setup(dir);
  const write = (text, message) => { fs.writeFileSync(path.join(dir, 'doc.md'), text); git(dir, 'add', 'doc.md'); git(dir, 'commit', '-qm', message); };
  write(base, 'base');
  git(dir, 'checkout', '-q', '-b', 'task');
  write(task, 'task');
  git(dir, 'checkout', '-q', 'main');
  write(main, 'main');
  assert.throws(() => git(dir, 'merge', '--no-ff', '-m', 'merge', 'task'));
  return dir;
}

// DH-1353: a configured merge driver that writes its markers inside lines left blocks the word merge never saw, so it
// reported none left and the lane committed the markers.
test('a merge driver that writes its markers mid-line cannot hide a conflict: the built-in merge shows it and it stays left', () => {
  const dir = conflicted('# Title\n\nalpha beta gamma\n', '# Title\n\nalpha MAIN gamma\n', '# Title\n\nalpha TASK gamma\n', (d) => {
    // The driver keeps the line of each side and writes `<<<<<<< ours` at the end of a line, the way a clause driver does.
    const driver = path.join(d, '..', `${path.basename(d)}-driver.cjs`);
    fs.writeFileSync(driver, `const fs = require('fs'); const [, , o, a, b] = process.argv;
fs.writeFileSync(a, '# Title\\n\\n' + fs.readFileSync(a, 'utf8').split('\\n')[2] + ' <<<<<<< ours\\n' + fs.readFileSync(b, 'utf8').split('\\n')[2] + ' >>>>>>> theirs\\n');
process.exit(1);\n`);
    git(d, 'config', 'merge.clause.driver', `"${process.execPath.replaceAll('\\', '/')}" "${driver.replaceAll('\\', '/')}" %O %A %B`);
    fs.writeFileSync(path.join(d, '.git/info/attributes'), 'doc.md merge=clause\n');
  });
  // The driver ran for the merge itself.
  assert.match(fs.readFileSync(path.join(dir, 'doc.md'), 'utf8'), /MAIN gamma <<<<<<< ours\n/);
  const r = wordMergeFile(dir, 'doc.md');
  assert.ok(r.left >= 1, JSON.stringify(r));
  // The file holds git's own conflict block, whole lines, and none of the driver's half-merged lines.
  assert.equal(fs.readFileSync(path.join(dir, 'doc.md'), 'utf8'), '# Title\n\n<<<<<<< ours\nalpha MAIN gamma\n||||||| base\nalpha beta gamma\n=======\nalpha TASK gamma\n>>>>>>> theirs\n');
});

test('a word merge whose result still holds a conflict marker is left, and the file stays as git left it', () => {
  const base = 'The guide keeps a whole paragraph on one line so that two tasks often change the same line.\n';
  const main = base.replace('whole', 'complete');
  // The task's side brings a marker into the text; the words merge, the marker would land in the commit.
  const task = base.replace('same line.', 'same line. <<<<<<< ours');
  const dir = conflicted(base, main, task);
  assert.deepEqual(wordMergeFile(dir, 'doc.md'), { merged: 0, left: 1, note: 'a conflict marker is left after the word merge, so the file stays as git left it' });
  assert.equal(fs.readFileSync(path.join(dir, 'doc.md'), 'utf8'), `<<<<<<< ours\n${main}||||||| base\n${base}=======\n${task}>>>>>>> theirs\n`);
});

// DH-2771: a git ended by a signal has no exit status, and its empty output was written over the document as a finished merge.
test('a git that breaks off while it shows the conflict leaves the file as git left it', { skip: process.platform === 'win32' }, () => {
  const repo = conflicted('alpha beta gamma\n', 'alpha beta MAIN\n', 'TASK beta gamma\n');
  git(repo, 'merge', '--abort');
  const wt = path.join(repo, 'wt');
  git(repo, 'worktree', 'add', '-q', '--detach', wt, 'main');
  assert.throws(() => git(wt, 'merge', '--no-ff', '-m', 'merge', 'task'));
  const before = fs.readFileSync(path.join(wt, 'doc.md'), 'utf8');
  const { PATH } = process.env;
  for (const end of ['kill -KILL $$', 'exit 3']) {
    process.env.PATH = gitStandIn(`case " $* " in *" merge-file --object-id "*) ${end} ;; esac`);
    let r;
    try { r = wordMergeFile(wt, 'doc.md'); } finally { process.env.PATH = PATH; }
    assert.equal(r.left, 1);
    assert.equal(r.merged, 0, end);
    assert.equal(fs.readFileSync(path.join(wt, 'doc.md'), 'utf8'), before, end);
  }
});

// DH-1785: the lane and the hornbook-conflict prepare gate run one word merge; a gate cannot import src and hb's host
// files cannot import a workflow component, so the module ships as two copies.
test('the two word merge module copies are byte-identical', () => {
  const root = path.join(import.meta.dirname, '..');
  const copy = (f) => fs.readFileSync(path.join(root, f), 'utf8');
  assert.equal(copy('components/workflows/.shared/wordmerge.mjs'), copy('components/backlog/lib/wordmerge.mjs'));
});
