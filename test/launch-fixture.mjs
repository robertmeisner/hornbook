import { hashFile, treeHash, walk } from '../src/util.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { spawn } from 'node:child_process';
import { builderIdentity } from '../src/build.mjs';
import { importHost } from '../src/host.mjs';
import { git, setup, makeReady, task, writeJsonFile } from './backlog-helpers.mjs';
import { installWorkflows, ledgerFiles, releaseContent, writeLock, writeWorkflows } from './release-fixture.mjs';
import { leftOnWindows } from './remove-folder.mjs';
import { placeStandIn } from './stand-in-binary.mjs';

export function launchMarkers(name) {
  const file = String(name).replaceAll('\\', '/');
  return {
    binary: file.includes('/tools/archon/'),
    lock: file.endsWith('/delivery.lock'),
    snapshot: file.includes('/hb/view-'),
  };
}

export function onMarker(fs, file, act, signal, missing) {
  if (signal?.aborted) return;
  let done = false;
  function stop() {
    done = true;
    clearInterval(recheck);
    clearTimeout(deadline);
    signal?.removeEventListener('abort', stop);
  }
  function check() {
    if (done || !fs.existsSync(file)) return;
    stop();
    act();
  }
  const recheck = setInterval(check, 250);
  const deadline = missing && setTimeout(() => {
    check();
    if (!done) {
      stop();
      missing();
    }
  }, 45000).unref();
  signal?.addEventListener('abort', stop, { once: true });
  check();
}

// A test that is cut off runs no cleanup, so the engine ends by itself. Longer than the five minutes hb gives a launch,
// shorter than the 30 minutes the suite gives a case.
const ENGINE_MS = 900000;

// Each engine invocation owns one row. The test publishes it by rename, independently of naming.
function engine(root, engineMs) {
  const fs = require('fs'), path = require('path');
  const file = name => path.join(root, name);
  const mark = name => fs.writeFileSync(file(name), '');
  const task = process.env.TEST_TASK;
  if (process.argv[2] === 'run') {
    const read = fs.readFileSync;
    fs.readFileSync = function (name, ...args) {
      if (launchMarkers(name).lock) mark('selected-' + task);
      return read.call(this, name, ...args);
    };
  }
  if (process.argv.includes('--supervise')) {
    fs.writeFileSync(file('supervisor-' + task), process.argv[1]);
    process.on('exit', () => mark('done-' + task));
  }
  if (process.argv.includes('--supervise')) {
    const open = fs.openSync;
    fs.openSync = function (name, ...args) {
      if (launchMarkers(name).snapshot) mark('snapshot-' + task);
      return open.call(this, name, ...args);
    };
  }
  if (!launchMarkers(process.execPath).binary) return;
  require('module').runMain = () => {};
  setTimeout(() => process.exit(1), engineMs).unref(); // Every wait below is a marker's, which keeps the process alive.
  const [cmd, arg] = process.argv.slice(2);
  const rows = path.basename(process.env.ARCHON_HOME) === 'previous' ? JSON.parse(fs.readFileSync(file('previous'))) : fs.readdirSync(root).filter(n => n.startsWith('row-')).map(n => JSON.parse(fs.readFileSync(file(n))));
  const send = data => { fs.writeSync(1, JSON.stringify(data)); process.exit(); };
  if (cmd === 'runs') {
    if (process.env.STOP_BEFORE && !fs.existsSync(file('stop'))) {
      mark('stop');
      return onMarker(fs, file('resume'), () => process.exit(1));
    }
    const list = rows.filter(r => process.argv.includes('--all') || r.metadata.workflow_source.origin === process.cwd());
    send({ runs: list.slice(0, Number(process.argv[process.argv.indexOf('--limit') + 1])), total: list.length });
  }
  if (cmd === 'status') send({ runs: rows });
  if (cmd === 'get') send(rows.find(r => r.id === arg) ?? null);
  if (cmd !== 'run') process.exit(1);
  const id = require('crypto').randomUUID();
  const flag = name => process.argv[process.argv.indexOf(name) + 1];
  if (process.argv.includes('--from')) {
    const git = (...args) => require('child_process').execFileSync('git', args, { windowsHide: true, encoding: 'utf8' }).trim();
    git('fetch', '-q', 'origin', flag('--base'));
    mark('fetch-' + task);
    const cut = () => {
      git('worktree', 'add', '-q', '-b', flag('--branch'), file('wt-' + task), flag('--from'));
      nameRun();
    };
    return onMarker(fs, file('cut-' + task), cut);
  }
  nameRun();
  function nameRun() {
    const active = JSON.parse(fs.readFileSync('.harness/active.json'));
    fs.writeFileSync(file('release-' + task), active.release);
    const row = { id, workflow_name: arg, status: 'running', user_message: process.argv.at(-1),
      metadata: { workflow_source: { origin: process.cwd() }, execution_owner: { pid: process.pid, host: require('os').hostname() } } };
    fs.writeFileSync(file('tmp-' + task), JSON.stringify(row));
    fs.renameSync(file('tmp-' + task), file('pending-' + task));
    fs.writeSync(1, 'logs/' + id + '.jsonl\n');
    onMarker(fs, file('finish'), () => {});
  }
}

// The engine can publish done just before Windows releases its executable.
export async function removeLaunchRoot(root, remove = fs.rmSync, pause = delay) {
  for (let retries = 0; ; retries++) {
    try { return remove(root, { recursive: true, force: true }); }
    catch (error) {
      if (['EBUSY', 'EPERM', 'ENOTEMPTY'].includes(error.code) && retries < 10) await pause(50);
      else if (leftOnWindows(root, error)) return;
      else throw error;
    }
  }
}

export function fixture(t, n, { mode, privateRoute = false, engineMs = ENGINE_MS } = {}) {
  // Positional grooms (n = 0) are --task grooms of their IDs (DH-2251), so those tasks exist; 12 shares a snapshot.
  const { root, project: p } = setup(n || 12);
  const f = name => path.join(root, name);
  const home = f('home');
  const bin = path.join(home, '.dev-harness/tools/archon/test', path.basename(process.execPath));
  fs.mkdirSync(path.dirname(bin), { recursive: true });
  placeStandIn(bin);
  let builder = builderIdentity();
  let host = importHost(path.resolve(import.meta.dirname, '..'), builder, { HB_HOME: home });
  const dir = path.join(p, '.harness/releases/test');
  fs.mkdirSync(dir, { recursive: true });
  fs.cpSync(path.join(p, '.harness/bin'), path.join(dir, 'bin'), { recursive: true });
  const facts = writeWorkflows(dir, { 'hornbook-task': ['x'], 'hornbook-groom': ['x'] });
  installWorkflows(p, dir);
  if (mode) writeJsonFile(dir, 'task-run-limit.json', { mode, limit: 1 });
  const tools = { archon: { version: 'test', bin: { [process.platform + '-' + process.arch]: path.basename(bin) } } };
  const lockFingerprint = writeLock(dir, tools);
  const content = releaseContent(dir);
  const activate = (id) => {
    const to = path.join(p, '.harness/releases', id);
    if (to !== dir) {
      fs.cpSync(dir, to, { recursive: true });
      const source = f('next-host');
      fs.cpSync(host, source, { recursive: true });
      fs.chmodSync(path.join(source, 'bin/hb.mjs'), 0o600);
      fs.appendFileSync(path.join(source, 'bin/hb.mjs'), '\n// second verified fixture host\n');
      // The files a host's fingerprint covers: the guide that came along with the copy is none of them (src/host.mjs).
      const files = walk(source).filter(name => !name.startsWith('docs/'));
      const sourceContent = treeHash(source, files);
      builder = { ...builder, revision: null, source: 'files:' + sourceContent, sourceContent, hostFingerprint: sourceContent,
        fingerprint: treeHash(source, files.filter(name => !name.startsWith('components/'))) };
      host = importHost(source, builder, { HB_HOME: home });
    }
    writeJsonFile(to, 'release.json', { id, content, lockFingerprint, skills: {}, gates: facts.gates, sessions: facts.sessions, tools });
    writeJsonFile(p, '.harness/active.json', { release: id, content, lockFingerprint, builder });
    writeJsonFile(p, '.harness/ledger.json', { release: id, files: ledgerFiles(dir), preexisting: Object.fromEntries(walk(path.join(dir, 'bin')).map(file => ['.harness/bin/' + file, hashFile(path.join(dir, 'bin', file))])), reused: {} });
  };
  activate('test');
  if (privateRoute) {
    git(root, 'init', '-q', '--bare', '-b', 'main', f('public.git'));
    git(p, 'remote', 'rename', 'origin', 'private');
    git(p, 'remote', 'add', 'origin', f('public.git'));
    git(p, 'push', '-q', 'origin', 'main');
    writeJsonFile(p, 'hornbook.json', { name: 'launch', workflowRemote: 'private' });
  }
  const commit = (push = true) => {
    git(p, 'add', '-f', '.harness/active.json', '.harness/ledger.json', '.harness/bin', '.archon', ...(privateRoute ? ['hornbook.json'] : []));
    git(p, 'commit', '-qm', 'activate');
    if (push) git(p, 'push', '-q', privateRoute ? 'private' : 'origin', 'main');
  };
  commit();
  if (!privateRoute && n) {
    task(p, ['set', 'parallel.max', '10'], { as: 'human:robert' });
    for (let i = 1; i <= n; i++) {
      makeReady(p, 'DH-' + i);
      task(p, ['claim', 'DH-' + i], { as: 'codex:w1' });
    }
  }
  const linked = () => {
    git(p, 'worktree', 'add', '-qb', 'side', f('side'));
    fs.cpSync(dir, f('side/.harness/releases/test'), { recursive: true });
    return f('side');
  };
  const shim = f('launch engine.cjs');
  const nodeOptions = '--require=' + JSON.stringify(shim);
  fs.writeFileSync(shim, onMarker.toString() + '\n' + launchMarkers.toString() + '\n(' + engine.toString() + ')(' + JSON.stringify(root) + ', ' + engineMs + ')');
  const mark = name => fs.writeFileSync(f(name), '');
  // A wait with a signal has no limit of its own: the end of the launching command, which hb limits, cancels it.
  const wait = (name, signal) => new Promise((resolve, reject) => {
    onMarker(fs, f(name), () => resolve(name), signal, signal ? undefined : () => reject(Error('missing ' + name)));
  });
  const publish = id => fs.renameSync(f('pending-' + id), f('row-' + id));
  const runs = [];
  function start(i, cwd = p, { positional = !n, build = n && !privateRoute, cli = host, env = {} } = {}) {
    const id = 'DH-' + i;
    const args = ['run', build ? 'hornbook-task' : 'hornbook-groom', ...(positional ? [id] : ['--task', id]), '--as', 'codex:w1', '--detach'];
    const child = spawn(process.execPath, [path.join(cli, 'bin/hb.mjs'), ...args], { cwd, windowsHide: true,
      env: { ...process.env, HB_HOME: home, ARCHON_HOME: f('archon'), TEST_TASK: id, NODE_OPTIONS: nodeOptions, ...env } });
    let out = '', stdout = '';
    child.stdout.on('data', d => { stdout += d; });
    for (const stream of [child.stdout, child.stderr]) stream.on('data', d => { out += d; });
    const done = new Promise(resolve => child.on('close', code => {
      console.log(id, code, code !== 0 ? out.trim().slice(-500) : stdout.match(/[0-9a-f]{8}-[0-9a-f-]{27}/i)?.[0], out.match(/warning: task-run limit.*/)?.[0] ?? '');
      resolve({ code, out });
    }));
    runs.push(done);
    async function event(name = 'pending-' + id) {
      const cancel = new AbortController();
      const result = await Promise.race([wait(name, cancel.signal), done]).finally(() => cancel.abort());
      return result;
    }
    return { id, child, done, event, async reached(name) {
      const result = await event(name);
      if (typeof result !== 'string') throw Error(result.out);
    } };
  }
  t.after(async () => {
    mark('cut-DH-1');
    mark('cut-DH-2');
    for (const name of fs.readdirSync(root).filter(n => n.startsWith('pending-'))) publish(name.slice(8));
    mark('finish');
    await Promise.all(runs);
    for (const name of fs.readdirSync(root).filter(n => /^(row|pending)-/.test(n))) await wait('done-' + name.split('-').slice(1).join('-'));
    await removeLaunchRoot(root);
  });
  return { p, f, shim, nodeOptions, host: () => host, start, wait, publish, linked, activate, commit, mark };
}
