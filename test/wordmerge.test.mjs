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

// A conflicted file of `main` and `task`, each changing `file` from `base` to its text; returns the repository.
function conflicted(base, main, task, setup = () => {}, file = 'doc.md') {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'wordmerge-'));
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'config', 'user.name', 'tester');
  git(dir, 'config', 'user.email', 'tester@example.com');
  setup(dir);
  const write = (text, message) => { fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true }); fs.writeFileSync(path.join(dir, file), text); git(dir, 'add', file); git(dir, 'commit', '-qm', message); };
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
  for (const [end, named] of [['kill -KILL $$', /ended by SIGKILL/], ['exit 3', /exit status 3/]]) {
    process.env.PATH = gitStandIn(`case " $* " in *" merge-file --object-id "*) ${end} ;; esac`);
    let r;
    try { r = wordMergeFile(wt, 'doc.md'); } finally { process.env.PATH = PATH; }
    assert.equal(r.left, 1);
    assert.equal(r.merged, 0, end);
    assert.match(r.note, named);
    assert.equal(fs.readFileSync(path.join(wt, 'doc.md'), 'utf8'), before, end);
  }
});

// DH-2839: code and JSON files take the word merge too, completely or not at all.
function merge(file, base, main, task) {
  const dir = conflicted(base, main, task, undefined, file);
  return { ...wordMergeFile(dir, file), text: fs.readFileSync(path.join(dir, file), 'utf8') };
}
const block = (main, base, task) => `<<<<<<< ours\n${main}||||||| base\n${base}=======\n${task}>>>>>>> theirs\n`;

test('imports both sides added at one place are kept from both, each identical line once', () => {
  const code = (imports) => `import fs from 'node:fs';\n${imports}\nexport const read = fs.readFileSync;\n`;
  const os = "import os from 'node:os';\n", url = 'import { URL, URLSearchParams as Q } from "node:url"\n', all = "import * as path from 'node:path';\n";
  for (const file of ['a.mjs', 'a.js']) assert.deepEqual(merge(file, code(''), code(os + all), code(url + all)), { merged: 1, left: 0, text: code(os + all + url) }, file);
});

test('a merged text with no valid syntax goes back to the conflict git shows, and the note says so', () => {
  const invalid = (language) => `the merged text is not valid ${language}, so the file keeps its conflicts`;
  // Both sides import the same name from two modules.
  const one = "import { join } from 'node:path';\n", two = "import { join } from './join.mjs';\n";
  assert.deepEqual(merge('a.mjs', 'export {};\n', `${one}export {};\n`, `${two}export {};\n`), { merged: 0, left: 1, note: invalid('JavaScript'), text: `${block(one, '', two)}export {};\n` });
  // One side changes the quotes of a string, the other puts a quoted word into it.
  const say = (first, word, last) => `export const text = ${first} the ${word} word ${last};\n`;
  const [base, main, task] = [say('"say', 'last', 'here"'), say("'say", 'last', "here'"), say('"say', "'last'", 'here"')];
  assert.deepEqual(merge('a.mjs', base, main, task), { merged: 0, left: 1, note: invalid('JavaScript'), text: block(main, base, task) });
  const json = (a, b) => `{ "a": "${a} text", "b": "${b} text" } // a comment\n`;
  assert.deepEqual(merge('a.json', json('old', 'old'), json('new', 'old'), json('old', 'new')), { merged: 0, left: 1, note: invalid('JSON'), text: block(json('new', 'old'), json('old', 'old'), json('old', 'new')) });
});

test('checking the syntax of a merged file never runs it', () => {
  const code = (a, b) => `throw new Error("${a} side and ${b} side");\n`;
  assert.deepEqual(merge('a.cjs', code('one', 'two'), code('ONE', 'two'), code('one', 'TWO')), { merged: 1, left: 0, text: code('ONE', 'TWO') });
});

test('a code file with one conflict left keeps all of them', () => {
  const code = (a, b, c) => `const names = [${a}, 'middle', ${b}];\n\nexport const first = names;\n\nexport const last = ${c};\n`;
  const r = merge('a.mjs', code("'a'", "'b'", 0), code("'A'", "'b'", 1), code("'a'", "'B'", 2));
  assert.deepEqual([r.merged, r.left, r.text.match(/^<{7} ours$/gm)?.length, r.text.match(/^>{7} theirs$/gm)?.length], [0, 2, 2, 2]);
});

test('a block of more than 10,000 words in a JSON file stays a conflict', () => {
  const json = (words, first, last) => `{ "text": "${first} ${'word '.repeat(words)}${last}" }\n`;
  const sides = (words) => [json(words, 'a', 'b'), json(words, 'A', 'b'), json(words, 'a', 'B')];
  const [base, main, task] = sides(12_000);
  const long = merge('a.json', base, main, task);
  assert.deepEqual([long.merged, long.left], [0, 1]);
  assert.ok(long.text === block(main, base, task));
  const short = merge('a.json', ...sides(9_000));
  assert.deepEqual([short.merged, short.left], [1, 0]);
  assert.ok(short.text === json(9_000, 'A', 'B'));
});

test('other additions at one place stay conflicts: statements, and imports that only run a module, carry attributes or span lines', () => {
  const added = [
    ["export const one = 1;\n", "export const two = 2;\n"],
    ["import './one.mjs';\n", "import './two.mjs';\n"],
    ["import one from './one.json' with { type: 'json' };\n", "import two from './two.json' with { type: 'json' };\n"],
    ["import {\n  one,\n} from './one.mjs';\n", "import {\n  two,\n} from './two.mjs';\n"],
    ["import one from './one.mjs';\n", "export const two = 2;\n"],
  ];
  for (const [ours, theirs] of added) {
    const r = merge('a.mjs', 'export {};\n', `${ours}export {};\n`, `${theirs}export {};\n`);
    assert.deepEqual([r.merged, r.left, r.note], [0, 1, undefined], ours);
    assert.match(r.text, /^<{7} ours\n/);
  }
});

test('a code file that is not UTF-8 stays byte for byte as git left it', () => {
  const code = (a, b) => Buffer.from(`export const text = "${a} caf\u00e9 ${b}";\n`, 'latin1');
  const dir = conflicted(code('one', 'two'), code('ONE', 'two'), code('one', 'TWO'), undefined, 'a.mjs');
  const before = fs.readFileSync(path.join(dir, 'a.mjs'));
  assert.deepEqual(wordMergeFile(dir, 'a.mjs'), { merged: 0, left: 1, note: 'the file is not UTF-8 text, so it stays as git left it' });
  assert.ok(fs.readFileSync(path.join(dir, 'a.mjs')).equals(before));
});

test('lock files, other kinds of file and the code and JSON of the state folder are not merged word by word', () => {
  const kind = { merged: 0, left: 1, note: 'files of this kind are not merged word by word' };
  for (const file of ['hornbook.lock.json', 'harness.lock.json', 'web/package-lock.json', '.hornbook/ledger.json', '.harness/bin/a.mjs', 'a.ts', 'a.txt']) {
    const { text, ...r } = merge(file, '{ "a": "one", "b": "two" }\n', '{ "a": "ONE", "b": "two" }\n', '{ "a": "one", "b": "TWO" }\n');
    assert.deepEqual(r, kind, file);
    assert.match(text, /^<{7} HEAD\n/, `${file} stays as git left it`);
  }
  assert.equal(merge('.hornbook/notes.md', 'one and two\n', 'ONE and two\n', 'one and TWO\n').left, 0);
});

// DH-1785: the lane and the hornbook-conflict prepare gate run one word merge; a gate cannot import src and hb's host
// files cannot import a workflow component, so the module ships as two copies.
test('the two word merge module copies are byte-identical', () => {
  const root = path.join(import.meta.dirname, '..');
  const copy = (f) => fs.readFileSync(path.join(root, f), 'utf8');
  assert.equal(copy('components/workflows/.shared/wordmerge.mjs'), copy('components/backlog/lib/wordmerge.mjs'));
});
