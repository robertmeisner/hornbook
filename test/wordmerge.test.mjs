// The word-level merge of conflict blocks (src/wordmerge.mjs): what it merges, what stays a conflict, and that it
// returns the text exactly.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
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
