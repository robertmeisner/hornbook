import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test, { after, before } from 'node:test';
import { removeFolder } from './remove-folder.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { initProject } from '../src/edit.mjs';
import { manifestPath } from '../src/names.mjs';
import { sha256, storeDir } from '../src/util.mjs';

const sh = (cwd, ...a) => execFileSync('git', a, { cwd, encoding: 'utf8', stdio: 'pipe', windowsHide: true }).trim();
const REFUSAL = 'not a git work tree; run git init, then hb init --local-remote';
const savedHome = process.env.HB_HOME;
let n = 0;

before(() => { process.env.HB_HOME = path.join(TEST_TMP, 'home'); });
after(() => {
  if (savedHome === undefined) delete process.env.HB_HOME; else process.env.HB_HOME = savedHome;
});

const project = () => {
  const dir = path.join(TEST_TMP, `p${++n}`, 'proj');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
};
const bareOf = (dir) => path.join(storeDir(), 'remotes', `proj-${sha256(path.resolve(dir)).slice(0, 8)}.git`);

test('refuses outside a git work tree, writes nothing, and a rerun after git init works', () => {
  const dir = project();
  assert.throws(() => initProject(dir, { localRemote: true }), { message: REFUSAL });
  assert.equal(fs.existsSync(manifestPath(dir)), false);
  assert.equal(fs.existsSync(path.join(storeDir(), 'remotes')), false);
  sh(dir, 'init', '-q', '-b', 'main');
  const { remote } = initProject(dir, { localRemote: true });
  assert.equal(sh(remote, 'rev-parse', '--is-bare-repository'), 'true');
  assert.equal(sh(dir, 'remote', 'get-url', 'origin'), remote);
});

test('a store folder that is empty or not a repository is initialised', () => {
  for (const fill of [false, true]) {
    const dir = project();
    sh(dir, 'init', '-q', '-b', 'main');
    const bare = bareOf(dir);
    fs.mkdirSync(bare, { recursive: true });
    if (fill) fs.writeFileSync(path.join(bare, 'stray.txt'), 'x');
    assert.equal(initProject(dir, { localRemote: true }).remote, bare);
    assert.equal(sh(bare, 'rev-parse', '--is-bare-repository'), 'true');
  }
});

test('a failed bare init removes the folder this call created and adds no remote', () => {
  const dir = project();
  sh(dir, 'init', '-q', '-b', 'main');
  sh(dir, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'first');
  sh(dir, 'checkout', '-q', '--detach');
  assert.throws(() => initProject(dir, { localRemote: true }));
  assert.equal(fs.existsSync(bareOf(dir)), false);
  assert.throws(() => sh(dir, 'remote', 'get-url', 'origin'));
});

test('a new folder inside another work tree is refused naming git init, and the outer repository gets no remote', () => {
  const outer = project();
  sh(outer, 'init', '-q', '-b', 'main');
  const inner = path.join(outer, 'sub', 'app');
  fs.mkdirSync(inner, { recursive: true });
  assert.throws(() => initProject(inner, { localRemote: true }), (err) => err.message.includes(`run git init in ${inner}`) && /not its root/.test(err.message));
  assert.throws(() => sh(outer, 'remote', 'get-url', 'origin'));
  assert.equal(fs.existsSync(manifestPath(inner)), false);
  assert.equal(fs.existsSync(path.join(storeDir(), 'remotes', `app-${sha256(path.resolve(inner)).slice(0, 8)}.git`)), false);
  // After git init in the folder it is its own root, and the remote goes to it.
  sh(inner, 'init', '-q', '-b', 'main');
  const { remote } = initProject(inner, { localRemote: true });
  assert.equal(sh(inner, 'remote', 'get-url', 'origin'), remote);
  assert.throws(() => sh(outer, 'remote', 'get-url', 'origin'));
});

test('a subfolder of a repository that already has an origin is refused, and the outer origin is left as it was', () => {
  const outer = project();
  sh(outer, 'init', '-q', '-b', 'main');
  const url = path.join(TEST_TMP, 'outer-origin.git');
  sh(outer, 'remote', 'add', 'origin', url);
  const inner = path.join(outer, 'sub', 'app');
  fs.mkdirSync(inner, { recursive: true });
  assert.throws(() => initProject(inner, { localRemote: true }), (err) => err.message.includes(`run git init in ${inner}`));
  assert.equal(sh(outer, 'remote', 'get-url', 'origin'), url);
  assert.equal(fs.existsSync(manifestPath(inner)), false);
});

// A repository on a detached HEAD: the bare init gets an empty branch name and fails.
const detached = () => {
  const dir = project();
  sh(dir, 'init', '-q', '-b', 'main');
  sh(dir, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'first');
  sh(dir, 'checkout', '-q', '--detach');
  return dir;
};

test('when the bare init fails, what this attempt created is removed and a folder that existed before stays with its content', () => {
  const remotes = path.join(storeDir(), 'remotes');
  const fresh = detached();
  assert.throws(() => initProject(fresh, { localRemote: true }));
  assert.equal(fs.existsSync(bareOf(fresh)), false);
  const kept = detached();
  const sibling = path.join(remotes, 'other.git', 'keep.txt');
  const own = path.join(bareOf(kept), 'keep.txt');
  for (const f of [sibling, own]) { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, 'mine'); }
  assert.throws(() => initProject(kept, { localRemote: true }));
  assert.equal(fs.readFileSync(sibling, 'utf8'), 'mine');
  assert.equal(fs.readFileSync(own, 'utf8'), 'mine');
  removeFolder(remotes);
});
