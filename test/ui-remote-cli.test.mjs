import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { projectsFile } from '../src/changes.mjs';
import { pageRecordPath } from '../src/ui-state.mjs';
import { git, makeProject, setup, task, tmp, writeJsonFile } from './backlog-helpers.mjs';
import { install } from './ui-page-helpers.mjs';

// Observe each real reader's first reply so a request never races the initial fetch.
const observe = encodeURIComponent(`
  process.on('worker', worker => {
    console.log('worker started');
    worker.once('message', reply => { if (reply.source || reply.failed) console.log('reader answered'); });
  });
`);
const cli = ['--import', 'data:text/javascript,' + observe, path.resolve(import.meta.dirname, '../bin/hb.mjs')];
const options = cwd => ({ cwd, timeout: 120000, env: { ...process.env, HB_HOME: tmp(), ARCHON_HOME: tmp() } });

function backlog(title) {
  const { project, remote } = setup(0);
  task(project, ['new', title], { as: 'claude:coord' });
  return { project, remote };
}

function address(title) {
  const { remote } = backlog(title);
  const store = path.join(path.dirname(remote), 'private shop', 'shop.git');
  fs.mkdirSync(path.dirname(store));
  fs.renameSync(remote, store);
  return pathToFileURL(store).href;
}

async function dashboard(cwd, args, check) {
  const opts = options(cwd);
  const child = spawn(process.execPath, [...cli, 'ui', '--port', '0', ...args], { ...opts, windowsHide: true });
  const closed = once(child, 'close');
  let stderr = '', stdout = '', url, pending = args.filter(a => a === '--remote').length;
  child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
  try {
    for await (const line of createInterface({ input: child.stdout })) {
      stdout += line + '\n';
      if (line === 'reader answered') pending--;
      if (line.startsWith('hb: ui: http')) url = new URL(line.slice(8));
      if (url && !pending) break;
    }
    assert.ok(url && !pending, `waiting for loopback URL and first replies: ${stdout}${stderr}`);
    assert.equal(url.hostname, '127.0.0.1');
    const page = await fetch(url);
    assert.equal(page.status, 200);
    const html = await page.text();
    const registry = projectsFile(opts.env);
    await check(new URL(page.url), html, registry);
    const stop = await fetch(new URL('/hb-ui/stop', url), {
      method: 'POST', headers: { origin: url.origin, 'x-hb-restart-token': /data-stop-token="([^"]+)"/.exec(html)[1] },
    });
    assert.equal(stop.status, 202);
    assert.doesNotMatch(await stop.text(), /file:/);
    assert.deepEqual(await closed, [0, null], stderr);
    assert.doesNotMatch([stdout, stderr, html, fs.existsSync(registry) ? fs.readFileSync(registry, 'utf8') : ''].join(''), /file:\/\/\//);
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await closed;
  }
}

test('remote alone opens List from an empty folder and ignores even an installed project', async () => {
  const remote = address('West inventory');
  const empty = tmp();
  const local = install(backlog('Unrequested inventory'));
  for (const cwd of [empty, local]) {
    await dashboard(cwd, ['--remote', remote], (url, html, registry) => {
      assert.match(url.pathname, /^\/p\/remote-[\w-]+\/tasks$/);
      assert.match(html, /West inventory/);
      assert.doesNotMatch(html, /Unrequested inventory/);
      assert.deepEqual([...html.matchAll(/<option value="(\/p\/[^"]+)"/g)].map(m => m[1]), [url.pathname]);
      assert.ok(!fs.existsSync(pageRecordPath(cwd)));
      assert.ok(!fs.existsSync(registry));
    });
  }
  assert.deepEqual(fs.readdirSync(empty), []);
});

test('All projects links two local and two remote backlogs including a private route with a decoy origin', async () => {
  const local = backlog('Local inventory');
  const first = install(local);
  const { project, remote } = makeProject();
  git(project, 'remote', 'rename', 'origin', 'private');
  git(project, 'remote', 'add', 'origin', local.remote);
  install(project, { name: 'lab' });
  writeJsonFile(project, 'harness.json', { name: 'lab', version: '1.0.0', workflowRemote: 'private' });
  task(project, ['init', '--prefix', 'DH'], { as: 'claude:coord' });
  task(project, ['new', 'Private inventory'], { as: 'claude:coord' });
  assert.ok(git(remote, 'rev-parse', 'refs/heads/hb/backlog'));
  const args = ['--project', first, '--remote', address('West inventory'), '--project', project, '--remote', address('East inventory')];
  await dashboard(tmp(), args, async (url, html) => {
    assert.equal(url.pathname, '/live');
    assert.match(html, /All projects/);
    const links = [...html.matchAll(/<li data-key="[^"]+"><a href="(\/p\/[^/"]+\/tasks)">([^<]+)<\/a>/g)];
    assert.equal(new Set(links.map(m => m[2])).size, 4);
    for (const [i, title] of ['Local', 'Private', 'West', 'East'].entries()) {
      const page = await fetch(new URL(links[i][1] + '?layout=list', url));
      assert.equal(page.status, 200);
      assert.ok((await page.text()).includes(title + ' inventory'), title);
    }
    for (const dir of [first, project]) assert.equal(JSON.parse(fs.readFileSync(pageRecordPath(dir))).project, dir);
  });
});

test('a forbidden helper address is refused before transfer without echoing it', () => {
  const cwd = tmp();
  const target = path.join(cwd, 'synthetic-marker').split(path.sep).join('/').replaceAll('%', '%%').replaceAll(' ', '% ');
  const opts = options(cwd);
  opts.env.GIT_ALLOW_PROTOCOL = 'ext';
  const result = spawnSync(process.execPath, [...cli, 'ui', '--remote', 'ext::git init --bare ' + target], { ...opts, windowsHide: true });
  assert.ifError(result.error);
  assert.notEqual(result.status, 0);
  assert.doesNotMatch(result.stdout + result.stderr, /synthetic-marker|worker started/);
  assert.deepEqual(fs.readdirSync(cwd), []);
  assert.match(result.stderr.toString(), /repository address/i);
});

for (const args of [['ui', 'inspect', '/live'], ['version']]) {
  test(args.join(' ') + ' rejects --remote before any reader starts', () => {
    const result = spawnSync(process.execPath, [...cli, ...args, '--remote', 'file:///C:/project%20files/shop.git'], { ...options(tmp()), windowsHide: true });
    assert.ifError(result.error);
    assert.equal(result.status, 2);
    assert.match(result.stderr.toString(), /unknown option '--remote'/);
    assert.equal(result.stdout.toString(), '');
  });
}
