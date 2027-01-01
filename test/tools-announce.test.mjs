import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { installTools } from '../src/archon.mjs';
import { sha256, writeFile, writeJson } from '../src/util.mjs';
import { builderIdentity } from '../src/build.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { preloadEnv } from './runtime-fakes.cjs';
import { sealRelease } from './release-fixture.mjs';

const CLI = path.resolve(import.meta.dirname, '../bin/hb.mjs');
const plat = `${process.platform}-${process.arch}`;
const RELEASE = 'dev-harness-1.0.0';
const BODIES = { zeta: Buffer.from('zeta-bytes'), rtk: Buffer.from('rtk-bytes'), ponytail: Buffer.from('ponytail-bytes') };

// Each test gets its own project and its own tool store, so an install in one test is not an installed tool in another.
function world() {
  const root = fs.mkdtempSync(path.join(TEST_TMP, 'tools-'));
  const project = path.join(root, 'project');
  const home = path.join(root, 'home');
  const tool = (name, repo, tag, version) => ({ version, repo, tag, assets: { [plat]: { name, sha256: sha256(BODIES[name]) } }, bin: { [plat]: name } });
  const release = {
    id: RELEASE,
    components: {},
    skills: {},
    // zeta is already installed below; only rtk and ponytail are missing.
    tools: {
      zeta: tool('zeta', 'someone/zeta', 'v0.1.0', '0.1.0'),
      rtk: tool('rtk', 'rtk-ai/rtk', 'v0.48.0', '0.48.0'),
      ponytail: tool('ponytail', 'someone/ponytail', 'v1.2.3', '1.2.3'),
    },
  };
  // Built by this hb, as hb apply records it, so hb's release check stays silent.
  writeJson(path.join(project, '.harness/active.json'), { release: RELEASE, builder: builderIdentity() });
  writeJson(path.join(project, `.harness/releases/${RELEASE}/release.json`), release);
  sealRelease(path.join(project, `.harness/releases/${RELEASE}`));
  const zeta = path.join(home, '.dev-harness/tools/zeta/0.1.0/zeta');
  fs.mkdirSync(path.dirname(zeta), { recursive: true });
  fs.writeFileSync(zeta, 'already here');
  return { root, project, home, zeta, release };
}

const rtkUrl = 'https://github.com/rtk-ai/rtk/releases/download/v0.48.0/rtk';
const ponytailUrl = 'https://github.com/someone/ponytail/releases/download/v1.2.3/ponytail';

// The shim replaces fetch in the child process: it records every request, answers HEAD with a size for rtk only, and
// serves each asset body. It never touches the network.
const SHIM = `
const fs = require('node:fs');
const bodies = { rtk: Buffer.from('rtk-bytes'), ponytail: Buffer.from('ponytail-bytes') };
globalThis.fetch = async (url, options = {}) => {
  const method = (options.method ?? 'GET').toUpperCase();
  fs.appendFileSync(process.env.HB_FETCH_LOG, method + ' ' + url + '\\n');
  if (method === 'HEAD') {
    const length = url.includes('/rtk/') ? '1234' : null;
    return { ok: true, status: 200, headers: { get: (name) => (name.toLowerCase() === 'content-length' ? length : null) } };
  }
  const body = url.includes('/rtk/') ? bodies.rtk : bodies.ponytail;
  return { ok: true, status: 200, arrayBuffer: async () => body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength) };
};
`;

test('AC 5, AC 6: hb tools announces each missing tool on stderr before downloading, leaves JSON on stdout, and is silent about installed ones', { skip: !!process.env.HB_TEST_BIN && 'fakes a process through a Node --require preload, which a compiled hb does not load' }, () => {
  const w = world();
  const shim = path.join(w.root, 'fetch-shim.cjs');
  const log = path.join(w.root, 'fetch.log');
  writeFile(shim, SHIM);
  const result = spawnSync(process.execPath, [CLI, 'tools', '--project', w.project], {
    cwd: TEST_TMP, encoding: 'utf8', windowsHide: true,
    env: { ...process.env, HB_HOME: w.home, HB_FETCH_LOG: log,
      // Model a non-agent caller even on hosts without /proc.
      HB_PROC_ROOT: w.root, HB_PROC_START: '1', ...preloadEnv(shim, process.env) },
  });
  assert.equal(result.status, 0, result.stderr);

  // One line per missing tool names the tool, its pinned version, asset, source URL, size and destination folder.
  const store = path.join(w.home, '.dev-harness/tools');
  assert.deepEqual(result.stderr.trim().split(/\r?\n/), [
    `hb: fetching rtk 0.48.0: rtk, 1234 bytes, from ${rtkUrl} to ${path.join(store, 'rtk/0.48.0')}`,
    `hb: fetching ponytail 1.2.3: ponytail, size unknown, from ${ponytailUrl} to ${path.join(store, 'ponytail/1.2.3')}`,
  ]);
  assert.equal(result.stderr.includes('zeta'), false, 'an installed tool produces no announcement');

  // The JSON result stays on stdout, so redirecting stdout alone gives valid JSON.
  const out = JSON.parse(result.stdout);
  assert.equal(out.rtk, path.join(store, 'rtk/0.48.0/rtk'));
  assert.equal(out.ponytail, path.join(store, 'ponytail/1.2.3/ponytail'));
  assert.equal(out.zeta, w.zeta);
  assert.equal(fs.readFileSync(out.rtk, 'utf8'), 'rtk-bytes');
  assert.equal(fs.readFileSync(out.ponytail, 'utf8'), 'ponytail-bytes');
  assert.equal(fs.readFileSync(w.zeta, 'utf8'), 'already here');

  // Only the two missing tools were requested, and every size probe came before the first download: no asset byte is
  // fetched before its announcement. The installed tool was never requested at all.
  const requests = fs.readFileSync(log, 'utf8').trim().split(/\r?\n/);
  assert.deepEqual(requests, [`HEAD ${rtkUrl}`, `HEAD ${ponytailUrl}`, `GET ${rtkUrl}`, `GET ${ponytailUrl}`]);
});

test('AC 5: announcements are emitted before the first download and only for missing tools, with an injected size probe', async () => {
  const w = world();
  const previous = process.env.HB_HOME;
  process.env.HB_HOME = w.home;
  const events = [];
  const previousFetch = globalThis.fetch;
  globalThis.fetch = async (url, options = {}) => {
    events.push(`fetch ${options.method ?? 'GET'} ${url}`);
    const body = url.includes('/rtk/') ? BODIES.rtk : BODIES.ponytail;
    return { ok: true, status: 200, arrayBuffer: async () => body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength) };
  };
  try {
    await installTools(w.project, {
      announce: (line) => events.push(`announce ${line}`),
      size: async (url) => {
        events.push(`size ${url}`);
        return url.includes('/rtk/') ? 1234 : null;
      },
    });
  } finally {
    globalThis.fetch = previousFetch;
    if (previous === undefined) delete process.env.HB_HOME; else process.env.HB_HOME = previous;
  }
  const firstDownload = events.findIndex((e) => e.startsWith('fetch GET'));
  assert.ok(firstDownload > 0);
  const announced = events.slice(0, firstDownload).filter((e) => e.startsWith('announce'));
  assert.equal(announced.length, 2);
  assert.match(announced[0], /^announce hb: fetching rtk 0\.48\.0: rtk, 1234 bytes, from /);
  assert.match(announced[1], /^announce hb: fetching ponytail 1\.2\.3: ponytail, size unknown, from /);
  assert.equal(events.some((e) => e.includes('zeta')), false);
});
