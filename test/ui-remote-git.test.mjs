import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { inherited, withConfigEntry } from '../src/git-longpaths.mjs';
import { openRemoteBacklog } from '../src/ui-remote-git.mjs';
import { git } from './backlog-helpers.mjs';
import { TEST_TMP } from './temp-root.mjs';

const ref = 'refs/heads/hb/backlog';
const marker = 'private-marker';
const https = `https://example.invalid/team/${marker}.git`;
const pin = 'a'.repeat(40);

test('one intact address reaches the restricted fetch and only an opaque identity comes back', async () => {
  const ids = new Set();
  for (const [protocol, address] of [
    ['https', https],
    ['ssh', `ssh://git@example.invalid:2222/${marker}.git`],
    ['ssh', `git@work-alias:team/${marker}.git`],
    ['file', pathToFileURL(path.join(TEST_TMP, `${marker} store`)).href],
    ['file', `file:///C:/project files/${marker}.git`],
  ]) {
    const calls = [];
    const env = {
      ...withConfigEntry(process.env, 'core.longpaths', 'true'),
      GIT_TRACE: '1', GIT_TRACE_PACKET: '1', GIT_CURL_VERBOSE: '1', GIT_ASKPASS: marker,
      GIT_REDIRECT_STDERR: marker, GCM_TRACE: marker, GIT_CONFIG_PARAMETERS: `'example.key'='${marker}'`,
    };
    const read = await openRemoteBacklog(address, { env, run(args, options) {
      calls.push({ args, ...options });
      return args[0] === 'rev-parse' ? pin + '\n' : '';
    } });
    try {
      assert.deepEqual(calls.map(c => c.args[0]), ['init', 'config', 'fetch', 'rev-parse']);
      assert.deepEqual(calls[1].args, ['config', '--null', '--get-regexp', `^protocol(\\.${protocol})?\\.allow$`]);
      assert.ok(calls.every(c => c.cwd === read.dir && !c.signal.aborted));
      assert.ok(calls.every(c => inherited(c.env) === 'true'));
      const { args, env: e } = calls[2];
      assert.deepEqual(args.slice(-3), ['--', address, `${ref}:${ref}`]);
      assert.equal(calls.flatMap(c => c.args).filter(a => a === address).length, 1);
      for (const flag of ['--no-tags', '--no-recurse-submodules', '--no-write-fetch-head']) assert.ok(args.includes(flag));
      assert.equal(e.GIT_ALLOW_PROTOCOL, protocol);
      assert.equal(e.GIT_TERMINAL_PROMPT, '0');
      assert.equal(e.HB_NO_QUESTIONS, '1');
      assert.ok(!e.GIT_ASKPASS && !e.GIT_CURL_VERBOSE);
      assert.ok(!e.GIT_REDIRECT_STDERR && !e.GCM_TRACE && !e.GIT_CONFIG_PARAMETERS);
      assert.ok(Object.entries(e).every(([k, v]) => !k.startsWith('GIT_TRACE') || v === '0'));
      assert.equal(read.commit, pin);
      assert.match(read.source.id, /^[a-f0-9]{64}$/);
      assert.ok(read.source.label && !ids.has(read.source.id));
      ids.add(read.source.id);
      assert.ok(!JSON.stringify(read).includes(marker));
      calls.length = 0;
      assert.equal(typeof read.refresh, 'function', 'the open store can fetch again');
      assert.equal(await read.refresh(), pin);
      assert.deepEqual(calls.map(c => c.args[0]), ['config', 'fetch', 'rev-parse']);
      assert.ok(calls.every(c => c.cwd === read.dir && !c.signal.aborted));
      assert.equal(calls[1].env.GIT_ALLOW_PROTOCOL, protocol);
      assert.deepEqual(calls[1].args.slice(-3), ['--', address, `+${ref}:${ref}`]);
    } finally { await read.dispose(); }
    assert.ok(!fs.existsSync(read.dir));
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
    await assert.rejects(openRemoteBacklog(address, { run() { started = true; } }), safeFailure(/address/i));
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
  await assert.rejects(openRemoteBacklog(address, { env }), safeFailure(/fetch/i));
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

test('a linked checkout reads just the backlog history, leaves both repositories intact and retains no URL', async t => {
  const root = fs.mkdtempSync(path.join(TEST_TMP, 'read-'));
  const source = path.join(root, 'private store.git');
  const project = path.join(root, 'notes');
  const linked = path.join(root, 'linked');
  git(root, 'init', '-q', '--bare', source);
  git(root, 'init', '-q', '-b', 'main', project);
  fs.writeFileSync(path.join(project, 'notes.txt'), 'unrelated');
  git(project, 'add', 'notes.txt');
  git(project, 'commit', '-qm', 'main');
  git(project, 'worktree', 'add', '-q', '--detach', linked);
  fs.writeFileSync(path.join(linked, 'notes.txt'), 'local edits');
  const commit = (tree, name, ...parents) => git(project, 'commit-tree', tree, '-m', name, ...parents);
  const task = commit('HEAD^{tree}', 'task');
  const tag = commit('HEAD^{tree}', 'tag');
  git(project, 'rm', '-q', 'notes.txt');
  fs.writeFileSync(path.join(project, 'sentinel'), 'ledger only');
  git(project, 'add', 'sentinel');
  const tree = git(project, 'write-tree');
  git(project, 'rm', '-qf', 'sentinel');
  const older = commit(tree, 'first receipt');
  const tip = commit(tree, 'second receipt', '-p', older);
  git(project, 'push', '-q', source, 'main', `${task}:refs/heads/hb/task/1`, `${tag}:refs/tags/other`, `${older}:refs/tags/receipt`);
  const url = pathToFileURL(source).href;
  await assert.rejects(openRemoteBacklog(url), /fetch/i);
  git(project, 'push', '-q', source, `${tip}:${ref}`);
  const global = path.join(root, 'global');
  git(root, 'config', '--file', global, 'core.logAllRefUpdates', 'always');
  const env = {
    ...process.env, GIT_CONFIG_GLOBAL: global, GIT_WORK_TREE: linked,
    GIT_DIR: git(linked, 'rev-parse', '--absolute-git-dir'), GIT_COMMON_DIR: path.join(project, '.git'),
    GIT_INDEX_FILE: path.join(project, '.git/index'), GIT_OBJECT_DIRECTORY: path.join(project, '.git/objects'),
    GIT_ALTERNATE_OBJECT_DIRECTORIES: path.join(source, 'objects'), GIT_TRACE2_EVENT: path.join(root, 'trace'),
  };
  const before = files(root);
  const read = await openRemoteBacklog(url, { env });
  try {
    assert.deepEqual(files(root), before);
    assert.equal(read.commit, tip);
    const { dir } = read;
    assert.equal(git(dir, 'rev-parse', '--is-bare-repository'), 'true');
    assert.equal(git(dir, 'for-each-ref', '--format=%(refname)'), ref);
    assert.equal(git(dir, 'show', `${read.commit}:sentinel`), 'ledger only');
    const reachable = git(source, 'rev-list', '--objects', '--no-object-names', ref).split('\n');
    assert.ok(reachable.includes(older));
    assert.deepEqual(git(dir, 'cat-file', '--batch-all-objects', '--batch-check=%(objectname)').split('\n').sort(), reachable.sort());
    const retained = files(dir);
    assert.ok(retained.has('config') && !retained.has('FETCH_HEAD') && !retained.has('sentinel'));
    for (const [file, bytes] of retained) {
      assert.ok(!bytes.includes(url) && !bytes.includes('private store') && !bytes.includes('private%20store'), file);
    }
  } finally { await read.dispose(); }
  assert.ok(!fs.existsSync(read.dir));

  const denied = path.join(root, 'denied');
  git(root, 'config', '--file', denied, 'protocol.file.allow', 'never');
  for (const [name, restricted] of [
    ['caller protocol list', { ...env, GIT_ALLOW_PROTOCOL: 'https' }],
    ['global file denial', { ...env, GIT_CONFIG_GLOBAL: denied }],
    ['process default denial', withConfigEntry(env, 'protocol.allow', 'never')],
    ['file transport requires user input', { ...env, GIT_PROTOCOL_FROM_USER: '0' }],
  ]) {
    await t.test(name, async () => {
      await assert.rejects(openRemoteBacklog(url, { env: restricted }).then(r => r.dispose()), /transport policy.*fetch/i);
    });
  }
});

test('Git errors and malformed pins are private failures and release the store', async () => {
  for (const fail of ['fetch', 'rev-parse']) {
    let dir;
    await assert.rejects(openRemoteBacklog(https, { run(args, { cwd }) {
      dir = cwd;
      if (args[0] === fail) {
        if (fail === 'fetch') throw Object.assign(new Error(https), { stderr: `access denied ${marker}` });
        return marker;
      }
      return '';
    } }), safeFailure(/fetch|commit/i));
    assert.ok(dir && !fs.existsSync(dir));
  }
});

test('cancellation waits for the held fetch to finish before removing its private store', async () => {
  const controller = new AbortController();
  const started = Promise.withResolvers();
  let pending = false;
  const read = openRemoteBacklog(https, { signal: controller.signal, async run(args, { signal, cwd }) {
    if (args[0] === 'init' || args[0] === 'config') return '';
    pending = true;
    started.resolve({ cwd, args });
    await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }));
    pending = false;
    throw new Error(marker);
  } });
  const { cwd, args } = await Promise.race([started.promise, read]);
  assert.equal(args[0], 'fetch');
  assert.ok(pending && fs.existsSync(cwd));
  controller.abort(new Error(marker));
  await assert.rejects(read, safeFailure(/cancel/i));
  assert.ok(!pending && !fs.existsSync(cwd));
});
