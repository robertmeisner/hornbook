import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { inherited, withConfigEntry } from '../src/git-longpaths.mjs';
import { fetchBacklog, transport } from '../src/ui-remote-git.mjs';
import { git } from './backlog-helpers.mjs';
import { TEST_TMP } from './temp-root.mjs';

const ref = 'refs/heads/hb/backlog';
const marker = 'private-marker';
const https = `https://example.invalid/team/${marker}.git`;
const pin = 'a'.repeat(40);
const own = 'refs/remotes/origin/hb/backlog';
// A new store folder for `address`, as the page gives it.
const project = (address) => ({ address, dir: path.join(fs.mkdtempSync(path.join(TEST_TMP, 'store-')), 'store') });

test('one intact address reaches the restricted fetch in its environment, and nothing that comes back names it', async () => {
  for (const [protocol, address] of [
    ['https', https],
    ['ssh', `ssh://git@example.invalid:2222/${marker}.git`],
    ['ssh', `git@work-alias:team/${marker}.git`],
    ['file', pathToFileURL(path.join(TEST_TMP, `${marker} store`)).href],
    ['file', `file:///C:/project files/${marker}.git`],
  ]) {
    const calls = [], shop = project(address);
    let held = false;
    const env = {
      ...withConfigEntry(process.env, 'core.longpaths', 'true'),
      GIT_TRACE: '1', GIT_TRACE_PACKET: '1', GIT_CURL_VERBOSE: '1', GIT_ASKPASS: marker,
      GIT_REDIRECT_STDERR: marker, GCM_TRACE: marker, GIT_CONFIG_PARAMETERS: `'example.key'='${marker}'`,
    };
    const run = (args, options) => {
      calls.push({ args, ...options });
      if (args[0] === 'ls-remote') return `ref: refs/heads/main\tHEAD\n${'b'.repeat(40)}\tHEAD\n${pin}\t${ref}\n`;
      if (args[0] === 'fetch') held = true;
      return args[0] === 'rev-parse' && held ? pin + '\n' : '';
    };
    const read = await fetchBacklog(shop, { env, run });
    assert.deepEqual(read, { ledger: pin, code: 'b'.repeat(40) });
    assert.deepEqual(calls.map(c => c.args[0]).filter(name => name !== 'rev-parse'), ['init', 'config', 'ls-remote', 'fetch']);
    assert.deepEqual(calls[1].args, ['config', '--null', '--get-regexp', `^protocol(\\.${protocol})?\\.allow$`]);
    assert.ok(calls.every(c => c.cwd === shop.dir && inherited(c.env) === 'true'));
    assert.ok(!calls.flatMap(c => c.args).some(a => a.includes(marker)), 'other users of the computer can read the arguments of a program');
    for (const { args, env: e } of calls) {
      const asks = ['ls-remote', 'fetch'].includes(args[0]);
      assert.deepEqual(Object.entries(e).filter(([k, v]) => /^GIT_CONFIG_VALUE_/.test(k) && v.includes(marker)).map(([, v]) => v), asks ? [address] : [], args[0]);
      assert.equal(e.GIT_NO_LAZY_FETCH, '1');
    }
    const { args, env: e } = calls.find(c => c.args[0] === 'fetch');
    for (const flag of ['--no-tags', '--no-recurse-submodules', '--no-write-fetch-head', '--no-filter', '--depth=1']) assert.ok(args.includes(flag), flag);
    assert.equal(args.at(-1), `+${ref}:${own}`);
    assert.equal(e.GIT_ALLOW_PROTOCOL, protocol);
    assert.equal(e.GIT_TERMINAL_PROMPT, '0');
    assert.equal(e.HB_NO_QUESTIONS, '1');
    assert.ok(!e.GIT_ASKPASS && !e.GIT_CURL_VERBOSE);
    assert.ok(!e.GIT_REDIRECT_STDERR && !e.GCM_TRACE && !e.GIT_CONFIG_PARAMETERS);
    assert.ok(Object.entries(e).every(([k, v]) => !k.startsWith('GIT_TRACE') || v === '0'));
    calls.length = 0;
    await fetchBacklog(shop, { env, run });
    assert.ok(!calls.some(c => c.args[0] === 'fetch'), 'a revision that is here is not fetched again');
  }
});

function safeFailure(reason) {
  return (error) => {
    assert.match(error.message, reason);
    assert.ok(!(error.stack + JSON.stringify(error)).includes(marker));
    assert.equal(error.cause, undefined);
    return true;
  };
}

test('helper syntax, options, ambiguous addresses and embedded credentials never reach Git', async () => {
  let started = false;
  for (const address of [
    'ext::echo', 'custom::target', '--upload-pack=bad', 'git://host/path', 'http://host/path', 'file://host/path',
    'ssh://-oProxyCommand=x/path', '-host:path', 'git@-host:path', 'host:path\nmore', 'C:/store', 'origin',
    `https://${marker}@host/path`, `https://host/path?token=${marker}`, `https://host/path#${marker}`,
    `ssh://git:${marker}@host/path`, `ssh://git%3A${marker}@host/path`, `git:${marker}@host:path`,
  ]) {
    assert.throws(() => transport(address), safeFailure(/address/i));
    await assert.rejects(fetchBacklog(project(address), { run() { started = true; } }), safeFailure(/address/i));
  }
  assert.equal(started, false);
});

test('a configured rewrite cannot start a forbidden helper', async () => {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'rewrite-'));
  const flag = path.join(dir, 'ran');
  const config = path.join(dir, 'config');
  const address = pathToFileURL(path.join(dir, 'store')).href;
  // Even a user who allows ext must not launch it. The stand-in would create a second bare repository.
  const target = flag.split(path.sep).join('/').replaceAll('%', '%%').replaceAll(' ', '% ');
  git(dir, 'config', '--file', config, 'protocol.ext.allow', 'always');
  const helper = `ext::git init --bare ${target}`;
  git(dir, 'config', '--file', config, `url.${helper}.insteadOf`, address);
  assert.equal(git(dir, '-c', `include.path=${config}`, 'ls-remote', '--get-url', address), helper);
  const env = { ...process.env, GIT_CONFIG_GLOBAL: config };
  await assert.rejects(fetchBacklog(project(address), { env }), safeFailure(/fetch/i));
  assert.ok(!fs.existsSync(flag));
});

function files(dir) {
  const contents = new Map();
  for (const name of fs.readdirSync(dir, { recursive: true })) {
    const file = path.join(dir, name);
    if (fs.statSync(file).isFile()) contents.set(name, fs.readFileSync(file));
  }
  return contents;
}

test('from a linked checkout only the newest backlog revision comes, both repositories stay as they are and the store holds no address', async t => {
  const root = fs.mkdtempSync(path.join(TEST_TMP, 'read-'));
  const source = path.join(root, 'private store.git');
  const notes = path.join(root, 'notes');
  const linked = path.join(root, 'linked');
  git(root, 'init', '-q', '--bare', source);
  git(root, 'init', '-q', '-b', 'main', notes);
  fs.writeFileSync(path.join(notes, 'notes.txt'), 'unrelated');
  git(notes, 'add', 'notes.txt');
  git(notes, 'commit', '-qm', 'main');
  git(notes, 'worktree', 'add', '-q', '--detach', linked);
  fs.writeFileSync(path.join(linked, 'notes.txt'), 'local edits');
  const commit = (tree, name, ...parents) => git(notes, 'commit-tree', tree, '-m', name, ...parents);
  const task = commit('HEAD^{tree}', 'task');
  const tag = commit('HEAD^{tree}', 'tag');
  git(notes, 'rm', '-q', 'notes.txt');
  fs.writeFileSync(path.join(notes, 'sentinel'), 'ledger only');
  git(notes, 'add', 'sentinel');
  const tree = git(notes, 'write-tree');
  git(notes, 'rm', '-qf', 'sentinel');
  const older = commit(tree, 'first receipt');
  const tip = commit(tree, 'second receipt', '-p', older);
  git(notes, 'push', '-q', source, 'main', `${task}:refs/heads/hb/task/1`, `${tag}:refs/tags/other`, `${older}:refs/tags/receipt`);
  const url = pathToFileURL(source).href;
  await assert.rejects(fetchBacklog(project(url)), /no hb\/backlog branch/);
  git(notes, 'push', '-q', source, `${tip}:${ref}`);
  const global = path.join(root, 'global');
  git(root, 'config', '--file', global, 'core.logAllRefUpdates', 'always');
  const env = {
    ...process.env, GIT_CONFIG_GLOBAL: global, GIT_WORK_TREE: linked,
    GIT_DIR: git(linked, 'rev-parse', '--absolute-git-dir'), GIT_COMMON_DIR: path.join(notes, '.git'),
    GIT_INDEX_FILE: path.join(notes, '.git/index'), GIT_OBJECT_DIRECTORY: path.join(notes, '.git/objects'),
    GIT_ALTERNATE_OBJECT_DIRECTORIES: path.join(source, 'objects'), GIT_TRACE2_EVENT: path.join(root, 'trace'),
  };
  const before = files(root);
  const shop = project(url), { dir } = shop;
  assert.equal((await fetchBacklog(shop, { env })).ledger, tip);
  assert.deepEqual(files(root), before);
  assert.equal(git(dir, 'for-each-ref', '--format=%(refname)'), own);
  assert.equal(git(dir, 'show', `${own}:sentinel`), 'ledger only');
  assert.deepEqual(git(dir, 'cat-file', '--batch-all-objects', '--batch-check=%(objectname)').split('\n').sort(),
    git(source, 'rev-list', '--objects', '--no-object-names', '-1', ref).split('\n').sort(), 'one revision, without the code, other branches or older receipts');
  assert.deepEqual(fs.readdirSync(dir), ['.git'], 'no file is checked out');
  if (process.platform !== 'win32') assert.equal(fs.statSync(dir).mode & 0o777, 0o700, 'for its user alone');
  for (const [file, bytes] of files(dir)) {
    assert.ok(!bytes.includes(url) && !bytes.includes('private store') && !bytes.includes('private%20store'), file);
  }

  const denied = path.join(root, 'denied');
  git(root, 'config', '--file', denied, 'protocol.file.allow', 'never');
  for (const [name, restricted] of [
    ['caller protocol list', { ...env, GIT_ALLOW_PROTOCOL: 'https' }],
    ['global file denial', { ...env, GIT_CONFIG_GLOBAL: denied }],
    ['process default denial', withConfigEntry(env, 'protocol.allow', 'never')],
    ['file transport requires user input', { ...env, GIT_PROTOCOL_FROM_USER: '0' }],
  ]) {
    await t.test(name, async () => {
      await assert.rejects(fetchBacklog(project(url), { env: restricted }), /transport policy.*fetch/i);
    });
  }
});

test('what Git says when it fails is kept out of the failure, as it can hold the address', async () => {
  for (const [fail, reason] of [['init', /private folder/i], ['config', /transport policy/i], ['ls-remote', /fetch/i], ['fetch', /fetch/i]]) {
    await assert.rejects(fetchBacklog(project(https), { run(args) {
      if (args[0] === fail) throw Object.assign(new Error(https), { stderr: `access denied ${marker}` });
      if (args[0] === 'rev-parse') throw new Error(marker);
      return args[0] === 'ls-remote' ? `${pin}\t${ref}\n` : '';
    } }), safeFailure(reason));
  }
});
