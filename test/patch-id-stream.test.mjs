// DH-1713: the backlog's patch comparison streams the diff through a temporary file, so no output buffer limits the
// size of a comparable change. A spawn seam forces a 64 KiB buffer in place of the real 256 MiB one.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test, { afterEach } from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { gitEnv, setGitSpawn } from '../components/backlog/lib/ledger.mjs';
import { patchId } from '../components/backlog/lib/patch-id.mjs';
import { asker } from '../components/backlog/lib/state.mjs';

const sh = (cwd, ...args) => {
  const res = spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true });
  assert.equal(res.status, 0, res.stderr);
  return res.stdout.trim();
};
function repo() {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'patch-'));
  sh(dir, 'init', '-q');
  sh(dir, 'config', 'user.email', 't@example.com');
  sh(dir, 'config', 'user.name', 't');
  fs.writeFileSync(path.join(dir, 'a.txt'), 'one\n');
  return { dir, commit: (msg) => { sh(dir, 'add', '-A'); sh(dir, 'commit', '-qm', msg); return sh(dir, 'rev-parse', 'HEAD'); } };
}
// The id the issue's shell pipeline gives for a..b.
const pipelineId = (dir, a, b) => {
  const res = spawnSync(`git diff --no-color --binary ${a} ${b} -- . ":(exclude)backlog" | git patch-id --stable`, { cwd: dir, shell: true, encoding: 'utf8', maxBuffer: 1 << 28, windowsHide: true });
  assert.equal(res.status, 0, res.stderr);
  return res.stdout.split(' ')[0];
};
// The real spawn with its output buffer forced to 64 KiB; records every git argument list.
function smallBuffer() {
  const calls = [];
  setGitSpawn({ spawn: (cmd, args, options) => { calls.push(args); return spawnSync(cmd, args, { ...options, maxBuffer: 64 * 1024, windowsHide: true }); } });
  return calls;
}
afterEach(() => setGitSpawn());

test('a diff larger than the output buffer still gives the shell pipeline id', () => {
  const r = repo();
  const a = r.commit('a');
  fs.writeFileSync(path.join(r.dir, 'big.txt'), Array.from({ length: 20000 }, (_, i) => `line ${i} of a large change that no buffer holds\n`).join(''));
  const b = r.commit('b');
  smallBuffer();
  const id = asker(r.dir).patchId(a, b);
  assert.notEqual(id, null);
  assert.equal(id, pipelineId(r.dir, a, b));
});

test('a text change and a binary file give the shell pipeline id; a change only under backlog/ is empty', () => {
  const r = repo();
  const a = r.commit('a');
  fs.writeFileSync(path.join(r.dir, 'a.txt'), 'one\ntwo\n');
  fs.writeFileSync(path.join(r.dir, 'b.bin'), Buffer.from([0, 1, 2, 255, 0, 128, 7, 0]));
  fs.mkdirSync(path.join(r.dir, 'backlog'));
  fs.writeFileSync(path.join(r.dir, 'backlog', 't.md'), 'task\n');
  const b = r.commit('b');
  fs.writeFileSync(path.join(r.dir, 'backlog', 't.md'), 'task changed\n');
  const c = r.commit('c');
  const ask = asker(r.dir);
  assert.equal(ask.patchId(a, b), pipelineId(r.dir, a, b));
  assert.match(ask.patchId(a, b), /^[0-9a-f]{40}$/);
  assert.equal(ask.patchId(b, c), 'empty');
});

test('the temporary diff folder is removed after a computed patch and after a failed one', () => {
  const r = repo();
  const a = r.commit('a');
  fs.writeFileSync(path.join(r.dir, 'a.txt'), 'two\n');
  const b = r.commit('b');
  const calls = smallBuffer();
  const folder = () => {
    const out = calls.flat().find((x) => x.startsWith('--output='));
    assert.ok(out, `no --output= argument in ${JSON.stringify(calls)}`);
    calls.length = 0;
    return path.dirname(out.slice('--output='.length));
  };
  const ask = asker(r.dir);
  assert.match(ask.patchId(a, b), /^[0-9a-f]{40}$/);
  const done = folder();
  assert.match(path.basename(done), /^hb-patch-/);
  assert.equal(fs.existsSync(done), false);
  assert.equal(ask.patchId('f'.repeat(40), b), null);
  const failed = folder();
  assert.equal(fs.existsSync(failed), false);
  assert.match(ask.patchCause('f'.repeat(40), b), /bad object f{40}/);
});

// --- many ranges in one group (DH-2780) ---

// A history with each kind of change that a group could treat unlike a single comparison, built once and copied per case.
let built;
function oddChanges() {
  if (!built) {
    const { dir, commit } = repo();
    sh(dir, 'config', 'core.autocrlf', 'false');
    sh(dir, 'config', 'gc.auto', '0');
    const put = (file, text) => { fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true }); fs.writeFileSync(path.join(dir, file), text); };
    const lines = (n, change = {}) => Array.from({ length: n }, (_, i) => `${change[i] ?? `line ${i}`}\n`).join('');
    const latin = (byte) => Buffer.concat([Buffer.from('caf'), Buffer.from([byte]), Buffer.from('\n')]);
    put('old name.txt', lines(40));
    put('notes.md', lines(20));
    put('docs/deep page.md', lines(9));
    put('run.sh', 'echo\n');
    put('z.txt', 'last\n');
    put('words.doc', 'Some Words\n');
    put('table.dat', lines(5));
    put('latin.txt', latin(0x65));
    const at = [commit('base')];
    const step = (name, fn) => { fn(); at.push(commit(name)); };
    // The mode change has no hunk, so its header is hashed with the file that follows it in the text.
    step('text, Markdown and a mode', () => { put('a.txt', 'one\ntwo\n'); put('notes.md', lines(20, { 9: 'other' })); sh(dir, 'update-index', '--chmod=+x', 'run.sh'); fs.chmodSync(path.join(dir, 'run.sh'), 0o755); });
    step('binary', () => put('b.bin', Buffer.from(Array.from({ length: 3000 }, (_, i) => (i * 7919) % 251))));
    step('renamed', () => { fs.renameSync(path.join(dir, 'old name.txt'), path.join(dir, 'näw name.txt')); put('näw name.txt', lines(40, { 3: 'moved' })); });
    step('Windows line ends', () => put('crlf.txt', 'one\r\ntwo\r\n'));
    step('lines like commit ids', () => put('ids.txt', `${at[0]}\n${at[4]}\ncommit ${at[1]}\ndiff --git a/x b/x\n`));
    step('text driver', () => { put('words.doc', 'Other Words\n'); put('docs/deep page.md', lines(9, { 0: '', 8: 'end' })); });
    step('attribute', () => put('table.dat', lines(5, { 2: 'cell' })));
    step('Latin-1', () => put('latin.txt', latin(0xe9)));
    step('submodule and a new empty file', () => { put('empty.txt', ''); sh(dir, 'update-index', '--add', '--cacheinfo', `160000,${at[0]},module`); fs.mkdirSync(path.join(dir, 'module')); });
    step('mode only', () => { sh(dir, 'update-index', '--chmod=-x', 'run.sh'); fs.chmodSync(path.join(dir, 'run.sh'), 0o644); });
    step('backlog only', () => put('backlog/t.md', 'task\n'));
    // Another change of the same line on a branch of its own, a byte apart from the one on the first line of commits.
    sh(dir, 'checkout', '-q', '-b', 'side', at[7]);
    put('latin.txt', latin(0xea));
    const side = commit('Latin-1, another letter');
    sh(dir, 'checkout', '-q', '-');
    // Each delivery names a reviewed and a landed range from one base; neighbours share a head.
    const delivered = at.slice(0, -2).map((base, i) => ({ reviewedHead: at[i + 1], range: { base, head: at[i + 2] } }));
    delivered.push({ reviewedHead: side, range: { base: at[7], head: at[8] } }, { reviewedHead: at[11], range: { base: at[10], head: at[11] } });
    const ranges = [...new Map(delivered.flatMap(({ reviewedHead, range }) => [[range.base, reviewedHead], [range.base, range.head]]).map((r) => [r.join(), r])).values()];
    built = { dir, at, side, delivered, ranges };
  }
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'odd-'));
  fs.cpSync(built.dir, dir, { recursive: true });
  return { ...built, dir };
}
const KINDS = ['patchId', 'contextPatchId'];
const idsAlone = (r) => KINDS.map((_, context) => r.ranges.map(([a, b]) => patchId(r.dir, a, b, gitEnv(), !!context).value));
// The ids one reader gives that has asked much before and knows the ranges to come, with the git commands it started.
function idsOfReader(r, { maxBuffer } = {}) {
  const calls = [];
  setGitSpawn({ spawn: (cmd, args, options) => { calls.push(args[0]); return spawnSync(cmd, args, { ...options, ...(maxBuffer && { maxBuffer }), windowsHide: true }); } });
  const ask = asker(r.dir);
  for (let i = 0; i < 60; i++) ask.hasCommit('HEAD');
  ask.expect?.(() => r.delivered);
  const ids = KINDS.map((kind) => r.ranges.map(([a, b]) => ask[kind](a, b)));
  setGitSpawn();
  return { ids, started: (name) => calls.filter((c) => c === name).length };
}
const attributes = (r, text) => fs.writeFileSync(path.join(r.dir, '.git/info/attributes'), text);

test('patches computed in a group have the ids each has alone', () => {
  const r = oddChanges();
  const alone = idsAlone(r);
  const { ids, started } = idsOfReader(r);
  assert.deepEqual(ids, alone);
  assert.ok(started('patch-id') <= 30, `${started('patch-id')} git patch-id processes for ${2 * r.ranges.length} ranges`);
  // A change of one byte that is not UTF-8 is a change of the id.
  const id = (head) => ids[0][r.ranges.findIndex(([a, b]) => a === r.at[7] && b === head)];
  assert.match(id(r.side), /^[0-9a-f]{40}$/);
  assert.notEqual(id(r.side), id(r.at[8]));
  assert.ok(ids[0].includes('empty'));
});

// DH-3124: ranges with the same paths, modes and contents on both sides have one text, so git computes it once.
// `a`: a base with two files; `same`: the change a..b also made on another base; the others differ from it in one thing.
function sameAndUnlike() {
  const { dir, commit } = repo();
  const put = (file, text) => fs.writeFileSync(path.join(dir, file), text);
  // Each commit has a branch of its own: a group takes only commits that a ref reaches.
  const branch = (from, name, fn) => { sh(dir, 'checkout', '-q', '-b', name.replaceAll(' ', '-'), from); fn(); return commit(name); };
  const a = commit('a');
  const b = branch(a, 'b', () => put('a.txt', 'two\n'));
  const other = branch(a, 'another file', () => put('other.txt', 'other\n'));
  const same = [other, branch(other, 'the same change', () => put('a.txt', 'two\n'))];
  const content = [a, branch(a, 'other content', () => put('a.txt', 'three\n'))];
  const mode = [a, branch(a, 'another mode', () => { put('a.txt', 'two\n'); sh(dir, 'update-index', '--chmod=+x', 'a.txt'); fs.chmodSync(path.join(dir, 'a.txt'), 0o755); })];
  const before = branch(a, 'another text before', () => put('a.txt', 'one\nmore\n'));
  return { dir, first: [a, b], same, unlike: [content, mode, [before, branch(before, 'the same text after', () => put('a.txt', 'two\n'))]] };
}
// The ids of a reader past its single questions that knows all `ranges`, and the ranges whose patch text it asked for.
function askTogether(dir, ranges, hurt = (res) => res) {
  const texts = new Set();
  setGitSpawn({ spawn: (cmd, args, options) => {
    const res = spawnSync(cmd, args, { ...options, windowsHide: true });
    if (args[0] !== 'diff-tree') return res;
    if (!args.includes('-p')) return hurt(res);
    for (const line of String(options.input).split('\n').filter(Boolean)) texts.add(line);
    return res;
  } });
  const ask = asker(dir);
  for (let i = 0; i < 60; i++) ask.hasCommit('HEAD');
  ask.expect(() => ranges.map(([base, head]) => ({ reviewedHead: head, range: { base, head } })));
  const ids = ranges.map(([x, y]) => ask.patchId(x, y));
  setGitSpawn();
  return { ids, texts: texts.size };
}

test('two ranges that make the same change are computed once, and each gets the id', () => {
  const { dir, first, same } = sameAndUnlike();
  const alone = patchId(dir, ...first, gitEnv()).value;
  assert.match(alone, /^[0-9a-f]{40}$/);
  assert.deepEqual(askTogether(dir, [first, same]), { ids: [alone, alone], texts: 1 });
});

test('a range with the same path but another mode or content has its own id, also when git cannot list the changes', () => {
  const { dir, first, same, unlike } = sameAndUnlike();
  const ranges = [first, same, ...unlike];
  const alone = ranges.map(([a, b]) => patchId(dir, a, b, gitEnv()).value);
  assert.equal(new Set(alone).size, 4);
  assert.deepEqual(askTogether(dir, ranges), { ids: alone, texts: 4 });
  const damage = {
    'exit status': (res) => ({ ...res, status: 128 }),
    'one range short': (res) => ({ ...res, stdout: res.stdout.slice(0, res.stdout.lastIndexOf(`${ranges.at(-1)[1]}\n`)) }),
    'another line': (res) => ({ ...res, stdout: `warning\n${res.stdout}` }),
  };
  for (const [name, hurt] of Object.entries(damage)) assert.deepEqual(askTogether(dir, ranges, hurt), { ids: alone, texts: 5 }, name);
});

test('the text driver of Git for Windows counts in a group too', () => {
  const r = oddChanges();
  const plain = idsAlone(r);
  sh(r.dir, 'config', 'diff.astextplain.textconv', 'sed s/Words/Text/');
  attributes(r, '*.doc diff=astextplain\n');
  const alone = idsAlone(r);
  assert.notDeepEqual(alone, plain);
  const { ids, started } = idsOfReader(r);
  assert.deepEqual(ids, alone);
  assert.ok(started('patch-id') <= 30, `${started('patch-id')} git patch-id processes for ${2 * r.ranges.length} ranges`);
});

test('a diff setting of the person counts in a group too', () => {
  const plain = idsAlone(oddChanges());
  const check = (r, name) => {
    const alone = idsAlone(r);
    assert.notDeepEqual(alone, plain, name);
    assert.deepEqual(idsOfReader(r).ids, alone, name);
  };
  const renames = oddChanges();
  sh(renames.dir, 'config', 'diff.renames', 'false');
  check(renames, 'diff.renames');
  const driver = oddChanges();
  sh(driver.dir, 'config', 'diff.colorful.command', 'true');
  attributes(driver, '*.txt diff=colorful\n');
  check(driver, 'diff.colorful.command');
  const before = process.env.GIT_EXTERNAL_DIFF;
  process.env.GIT_EXTERNAL_DIFF = 'true';
  try { check(oddChanges(), 'GIT_EXTERNAL_DIFF'); } finally { if (before === undefined) delete process.env.GIT_EXTERNAL_DIFF; else process.env.GIT_EXTERNAL_DIFF = before; }
});

test('attributes that are not checked out count in a group as they do alone', () => {
  const r = oddChanges();
  const file = path.join(r.dir, '.gitattributes');
  fs.writeFileSync(file, '*.dat -diff\n');
  sh(r.dir, 'add', '.gitattributes');
  const checkedOut = idsAlone(r);
  fs.rmSync(file);
  const alone = idsAlone(r);
  assert.notDeepEqual(alone, checkedOut);
  assert.deepEqual(idsOfReader(r).ids, alone);
});

test('a missing object leaves the other ranges their ids', () => {
  const r = oddChanges();
  const blob = sh(r.dir, 'rev-parse', `${r.at[2]}:b.bin`);
  fs.rmSync(path.join(r.dir, '.git/objects', blob.slice(0, 2), blob.slice(2)), { force: true });
  const { ids, started } = idsOfReader(r);
  assert.deepEqual(ids, idsAlone(r));
  // Only the ranges in which the file appears need it.
  assert.deepEqual(r.ranges.filter((_, i) => ids[0][i] === null).map(([a, b]) => [r.at.indexOf(a), r.at.indexOf(b)]), [[0, 2], [1, 2], [1, 3]]);
  assert.ok(started('diff-tree') <= 2, `${started('diff-tree')} git diff-tree processes`);
});

test('a group whose text is larger than the output buffer leaves no answer and its ranges are asked alone', () => {
  const r = oddChanges();
  const { ids, started } = idsOfReader(r, { maxBuffer: 4096 });
  assert.deepEqual(ids, idsAlone(r));
  assert.ok(started('diff-tree') <= 2, `${started('diff-tree')} git diff-tree processes`);
});
