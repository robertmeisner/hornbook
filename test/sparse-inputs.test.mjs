// DH-1647: the shared step script sparse.mjs narrows a linked run worktree to the paths a domain workflow declares, plus
// the root files, .archon/, .claude/, .agents/, the state folder and the release ledger's files, restores the kept LFS files
// from the local store offline, and refuses, changing nothing, in the main worktree or without extensions.worktreeConfig.
// The repositories are temporary and offline; the LFS case runs the machine's git-lfs with its filter in the repository's
// own config, and the machine's global and system Git config are shut out.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';

const SCRIPT = path.resolve(import.meta.dirname, '../components/workflows/.shared/sparse.mjs');
const emptyConfig = path.join(TEST_TMP, 'empty.gitconfig');
fs.writeFileSync(emptyConfig, '');
Object.assign(process.env, { GIT_CONFIG_GLOBAL: emptyConfig, GIT_CONFIG_NOSYSTEM: '1' });
delete process.env.GIT_LFS_SKIP_SMUDGE;

const git = (cwd, args, env = process.env) => execFileSync('git', args, { cwd, env, encoding: 'utf8', windowsHide: true });
const run = (cwd, ...patterns) => spawnSync(process.execPath, [SCRIPT, ...patterns], { cwd, encoding: 'utf8', windowsHide: true });
const exists = (dir, file) => fs.existsSync(path.join(dir, file));

const FILES = {
  'hornbook.json': '{}\n',
  'AGENTS.md': '# rules\n',
  '.archon/workflows/own.yaml': 'name: own\n',
  '.hornbook/ledger.json': `${JSON.stringify({ release: 'r1', files: { 'docs/harness-note.md': 'h' }, preexisting: {} })}\n`,
  'docs/harness-note.md': 'note\n',
  'media/a/x.bin': 'clip a\n',
  'media/b/y.bin': 'clip b\n',
};

// A repository with FILES committed (the media in LFS when `lfs`) and one linked worktree, made with pointers when `lfs`.
function fixture(name, { worktreeConfig = true, lfs = false } = {}) {
  const main = path.join(TEST_TMP, name);
  git(TEST_TMP, ['init', '-q', '-b', 'main', main]);
  git(main, ['config', 'user.email', 'test@example.com']);
  git(main, ['config', 'user.name', 'test']);
  if (lfs) {
    git(main, ['lfs', 'install', '--local']);
    fs.writeFileSync(path.join(main, '.gitattributes'), '*.bin filter=lfs diff=lfs merge=lfs -text\n');
  }
  for (const [file, text] of Object.entries(FILES)) {
    fs.mkdirSync(path.dirname(path.join(main, file)), { recursive: true });
    fs.writeFileSync(path.join(main, file), text);
  }
  git(main, ['add', '.']);
  git(main, ['commit', '-q', '-m', 'fixture']);
  // An unreachable remote: an LFS fetch would fail, so content can come only from the local store.
  git(main, ['remote', 'add', 'origin', path.join(TEST_TMP, `${name}-missing-remote`)]);
  if (worktreeConfig) git(main, ['config', 'extensions.worktreeConfig', 'true']);
  const worktree = path.join(TEST_TMP, `${name}-run`);
  git(main, ['worktree', 'add', '-q', worktree], lfs ? { ...process.env, GIT_LFS_SKIP_SMUDGE: '1' } : process.env);
  return { main, worktree };
}

// Every file under `dir` with its bytes, the main repository's .git folder left out.
function snapshot(dir, rel = '') {
  const out = {};
  for (const entry of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
    const file = path.posix.join(rel, entry.name);
    if (entry.isDirectory()) { if (file !== '.git') Object.assign(out, snapshot(dir, file)); }
    else out[file] = fs.readFileSync(path.join(dir, file), 'utf8');
  }
  return out;
}

const plain = fixture('plain');
const narrowed = run(plain.worktree, 'media/a/**');

test('AC 1: a linked run worktree keeps the declared paths, the root files, .archon/, the state folder and ledger-listed files, and drops the rest', () => {
  assert.equal(narrowed.status, 0, `${narrowed.stdout}\n${narrowed.stderr}`);
  for (const file of ['media/a/x.bin', 'hornbook.json', 'AGENTS.md', '.archon/workflows/own.yaml', '.hornbook/ledger.json', 'docs/harness-note.md']) {
    assert.ok(exists(plain.worktree, file), `${file} kept`);
  }
  assert.equal(fs.readFileSync(path.join(plain.worktree, 'media/a/x.bin'), 'utf8'), 'clip a\n');
  assert.equal(exists(plain.worktree, 'media/b/y.bin'), false, 'media/b/y.bin left out');
  // The narrowing is the worktree's own: the main checkout keeps every file.
  assert.ok(exists(plain.main, 'media/b/y.bin'));
});

test('AC 2: the output names each given pattern and the count of tracked files left out', () => {
  const two = fixture('two-patterns');
  const r = run(two.worktree, 'media/a/**', 'docs/*.md');
  assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
  assert.match(r.stdout, /media\/a\/\*\*/);
  assert.match(r.stdout, /docs\/\*\.md/);
  assert.match(r.stdout, /left out 1 tracked file\b/);
  assert.match(narrowed.stdout, /media\/a\/\*\*/);
  assert.match(narrowed.stdout, /left out 1 tracked file\b/);
});

test('AC 3: without extensions.worktreeConfig the script refuses, naming the Git command, and changes nothing', () => {
  const bare = fixture('no-worktree-config', { worktreeConfig: false });
  const files = snapshot(bare.worktree);
  const config = fs.readFileSync(path.join(bare.main, '.git/config'));
  const r = run(bare.worktree, 'media/a/**');
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /git config extensions\.worktreeConfig true/);
  assert.deepEqual(snapshot(bare.worktree), files);
  assert.deepEqual(fs.readFileSync(path.join(bare.main, '.git/config')), config);
});

test('AC 4: in a pointer worktree with an unreachable remote, a declared LFS file gets its content from the local store and an undeclared one is absent', () => {
  const lfs = fixture('lfs', { lfs: true });
  assert.match(fs.readFileSync(path.join(lfs.worktree, 'media/a/x.bin'), 'utf8'), /^version https:\/\/git-lfs\.github\.com\/spec\/v1/);
  const r = run(lfs.worktree, 'media/a/**');
  assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
  assert.equal(fs.readFileSync(path.join(lfs.worktree, 'media/a/x.bin'), 'utf8'), 'clip a\n');
  assert.equal(exists(lfs.worktree, 'media/b/y.bin'), false);
  assert.match(git(lfs.worktree, ['ls-files', '-t', '--', 'media/b/y.bin']), /^S /);
});

test('AC 5: in the main worktree the script refuses, saying it narrows only a linked run worktree, and every file stays', () => {
  const files = snapshot(plain.main);
  const r = run(plain.main, 'media/a/**');
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /narrows only a linked run worktree/);
  assert.deepEqual(snapshot(plain.main), files);
});
