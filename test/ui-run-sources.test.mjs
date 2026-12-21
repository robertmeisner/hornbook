import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { setup, snapshot } from './backlog-helpers.mjs';
import { boxFor, install } from './ui-page-helpers.mjs';
import { pageRecordPath } from '../src/ui-state.mjs';

const at = '2026-10-01T10:00:00.000Z';
const row = { run: 'a'.repeat(64), attempt: 'b'.repeat(64), at, status: 'running', task: 'DH-1', workflow: 'hornbook-task' };
const report = { version: 1, system: 'windows', project: 'shop-win', observedAt: at, warnings: [], runs: [row] };
const studio = { machine: 'Studio', system: 'windows', project: 'shop-win', file: 'one.json' };
const sources = [studio, { machine: 'Studio', system: 'wsl', project: 'shop-wsl', file: 'two.json' },
  { ...studio, machine: 'Café Nord', file: 'three.json' }];

test('one dashboard keeps local navigation and filters identical attempts by source', async t => {
  const dirs = ['shop', 'books'].map(name => install(snapshot('ui-sources', () => setup(1)), { name }));
  const { root } = boxFor('sources');
  const manifest = path.join(root, 'sources.json');
  fs.writeFileSync(manifest, JSON.stringify(sources));
  for (const { file, system, project } of sources) {
    fs.writeFileSync(path.join(root, file), JSON.stringify({ ...report, system, project, log: 'private-decoy' }));
  }
  const probe = path.join(root, 'listen.cjs');
  fs.writeFileSync(probe, `const server = require('node:net').Server.prototype;
    const listen = server.listen;
    server.listen = function (...args) { console.log('listen-call'); return listen.apply(this, args); };`);
  const child = spawn(process.execPath, ['--require', probe, 'bin/hb.mjs', 'ui', '--port', '0',
    ...dirs.flatMap(dir => ['--project', dir])], { env: { ...process.env, HB_UI_SOURCES: manifest }, timeout: 45000 });
  const exit = once(child, 'close');
  t.after(async () => { if (child.exitCode === null) child.kill(); await exit; });
  let stdout = '', stderr = '';
  child.stderr.on('data', chunk => { stderr += chunk; });
  for await (const chunk of child.stdout.iterator({ destroyOnReturn: false })) {
    stdout += chunk;
    if (stdout.includes('ui start reads done')) break;
  }
  assert.ok(stdout.includes('ui start reads done'), JSON.stringify([child.exitCode, stdout, stderr]));
  const base = new URL(stdout.match(/http:\/\/127\.0\.0\.1:\d+\//)[0]);
  for (const dir of dirs) {
    const record = JSON.parse(fs.readFileSync(pageRecordPath(dir)));
    assert.equal(record.pid, child.pid);
    assert.equal(String(record.port), base.port);
  }
  const get = async route => {
    const response = await fetch(new URL(route, base));
    assert.equal(response.status, 200);
    return response.text();
  };
  const overview = await get('/overview');
  assert.ok(overview.includes('href="/combined-runs"'));
  for (const [query, expected] of [['', [0, 1, 2]], ['machine=Studio', [0, 1]], ['system=windows', [0, 2]],
    ['project=shop-wsl', [1]], ['machine=Caf%C3%A9+Nord&system=windows&project=shop-win', [2]],
    ['machine=Studio&system=wsl&project=shop-win', []], ['machine=%3Cprivate-decoy%3E', []]]) {
    const page = await get('/combined-runs?' + query);
    assert.ok(page.includes('href="/overview">All projects</a>'));
    assert.ok(!page.includes('private-decoy'));
    const matches = [...page.matchAll(/<tr data-key="[^"]+"><td>([^<]+)<\/td><td>([^<]+)<\/td><td>([^<]+)<\/td>/g)];
    assert.deepEqual(matches.map(m => m.slice(1)), expected.map(i => {
      const { machine, system, project } = sources[i];
      return [machine, system, project];
    }), query);
  }
  for (const view of ['tasks', 'workflows']) {
    const route = overview.match(new RegExp('href="(/p/[^/]+/' + view + ')"'))[1];
    assert.ok((await get(route)).includes('<main'));
  }
  assert.equal(stdout.match(/listen-call/g)?.length, 1);
  assert.ok(!stderr.includes('private-decoy'));
  assert.deepEqual(fs.readdirSync(root).sort(), ['listen.cjs', 'one.json', 'sources.json', 'three.json', 'two.json']);
});
