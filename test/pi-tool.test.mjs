// DH-1563: Pi is a pinned, checksum-verified tool a project opts in to. Its Unix archives unpack into a `pi/` folder,
// so a tool's executable may be one wrapper folder plus a file name; the installer refuses an archive entry that would
// leave the install folder. Fixture archives are written from Node (tool-archive.mjs) and served by a stubbed fetch: no network.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { doctor, printDoctor } from '../src/doctor.mjs';
import { validate } from '../src/manifest.mjs';
import { lockPath } from '../src/names.mjs';
import { readLocal } from '../src/project.mjs';
import { resolveComponent } from '../src/resolve.mjs';
import { installTool, toolInstalled, toolPath } from '../src/tools.mjs';
import { readJson, sha256, storeDir, treeHash, walk, writeFile, writeJson } from '../src/util.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { tarGz } from './tool-archive.mjs';

const repoRoot = path.resolve(import.meta.dirname, '..');
const HOME = path.join(TEST_TMP, 'pi-home');
process.env.HB_HOME = HOME;
const STORE = path.join(storeDir(), 'tools');
const plat = `${process.platform}-${process.arch}`;

let served;
globalThis.fetch = async (url) => {
  const body = served.get(url);
  if (!body) return { ok: false, status: 404 };
  return { ok: true, status: 200, text: async () => body.toString(), arrayBuffer: async () => body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength) };
};

let n = 0;
// A pinned tool whose one asset for this platform is the given archive; `sum` overrides the pinned digest.
function serve(bytes, bin, sum = sha256(bytes)) {
  const name = `fixture-${++n}`;
  const tool = { version: '1.8.0', repo: 'fixture/pi', tag: 'v1.8.0', assets: { [plat]: { name: `${name}.tar.gz`, sha256: sum } }, bin: { [plat]: bin } };
  served = new Map([[`https://github.com/fixture/pi/releases/download/v1.8.0/${name}.tar.gz`, bytes]]);
  return { name, tool, dir: path.join(STORE, name, '1.8.0') };
}

// The SHA256SUMS lines of the release for the three archives hb uses.
const PI_SUMS = `fbf4a8baf545d3f020c75f69bc4a4222ccad5c30a526c17d54716d7c7069f208  pi-darwin-arm64.tar.gz
993e539ef8b49a0b90e6ea2bf343521af1f340917e4bbeef66c30b71711a0966  pi-linux-x64.tar.gz
e5a6085dabaeb534bf3893efab2976c56513dc14b61434e8e70c62af624950ee  pi-windows-x64.zip
`;

test('AC 1: the shipped profile pins Pi 1.12.0 off, this repository opts in, and the pin resolves to the three release digests', async (t) => {
  const pi = readJson(path.join(repoRoot, 'profiles/default/hornbook.json')).components.pi;
  assert.equal(pi.kind, 'tool');
  assert.equal(pi.enabled, false);
  assert.deepEqual(pi.source, { type: 'github-release', repo: 'earendil-works/pi', constraint: '1.12.0' });
  assert.equal(pi.checksums, 'SHA256SUMS');
  assert.deepEqual(pi.assets, { 'win32-x64': 'pi-windows-x64.zip', 'linux-x64': 'pi-linux-x64.tar.gz', 'darwin-arm64': 'pi-darwin-arm64.tar.gz' });
  assert.deepEqual(pi.bin, { 'win32-x64': 'pi.exe', 'linux-x64': 'pi/pi', 'darwin-arm64': 'pi/pi' });
  assert.deepEqual(readJson(path.join(repoRoot, 'hornbook.json')).components.pi, { enabled: true });

  // The tag lookup is answered by a local repository, the two reads of the release by the stubbed fetch.
  const upstream = path.join(TEST_TMP, 'pi-upstream');
  const git = (...args) => execFileSync('git', ['-C', upstream, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { stdio: 'pipe', windowsHide: true });
  fs.mkdirSync(upstream);
  git('init', '-q');
  git('commit', '-q', '--allow-empty', '-m', 'release');
  git('tag', 'v1.12.0');
  const rewrite = { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: `url.${upstream}.insteadOf`, GIT_CONFIG_VALUE_0: 'https://github.com/earendil-works/pi' };
  const saved = Object.keys(rewrite).map((key) => [key, process.env[key]]);
  t.after(() => { for (const [key, value] of saved) if (value === undefined) delete process.env[key]; else process.env[key] = value; });
  Object.assign(process.env, rewrite);
  const assets = PI_SUMS.trim().split('\n').map((line) => line.split('  ')).map(([sum, name]) => ({ name, digest: `sha256:${sum}` }));
  served = new Map([
    ['https://github.com/earendil-works/pi/releases/download/v1.12.0/SHA256SUMS', Buffer.from(PI_SUMS)],
    ['https://api.github.com/repos/earendil-works/pi/releases/tags/v1.12.0', Buffer.from(JSON.stringify({ assets }))],
  ]);
  const lock = readJson(lockPath(repoRoot)).components.pi;
  const pinOf = ({ version, tag, assets: files }) => ({ version, tag, digests: Object.fromEntries(Object.entries(files).map(([p, a]) => [p, a.sha256])) });
  const release = {
    version: '1.12.0',
    tag: 'v1.12.0',
    digests: {
      'win32-x64': 'e5a6085dabaeb534bf3893efab2976c56513dc14b61434e8e70c62af624950ee',
      'linux-x64': '993e539ef8b49a0b90e6ea2bf343521af1f340917e4bbeef66c30b71711a0966',
      'darwin-arm64': 'fbf4a8baf545d3f020c75f69bc4a4222ccad5c30a526c17d54716d7c7069f208',
    },
  };
  // DH-3108: this repository's lock moves with its next activation. An entry of 1.11.0 must not be kept then.
  const waits = lock.version === '1.11.0';
  assert.deepEqual(pinOf(await resolveComponent('pi', pi, waits ? lock : undefined)), release);
  if (!waits) assert.deepEqual(pinOf(lock), release);
});

test('AC 2: an archive with a pi/ wrapper installs an executable pi/pi, and a flat one still installs', async () => {
  const wrapped = serve(tarGz([{ name: 'pi/', type: '5' }, { name: 'pi/pi', body: '#!/bin/sh\necho pi\n' }, { name: 'pi/package.json', body: '{}', mode: 0o644 }]), 'pi/pi');
  const bin = await installTool(wrapped.name, wrapped.tool);
  assert.equal(bin, path.join(wrapped.dir, 'pi', 'pi'));
  assert.equal(toolPath(wrapped.name, wrapped.tool), bin);
  assert.equal(toolInstalled(wrapped.name, wrapped.tool), true);
  if (process.platform !== 'win32') assert.ok(fs.statSync(bin).mode & 0o100, 'the executable bit is set');
  assert.equal(fs.existsSync(path.join(wrapped.dir, `${wrapped.name}.tar.gz`)), false, 'the archive is removed after unpacking');

  const flat = serve(tarGz([{ name: 'tool', body: 'flat' }]), 'tool');
  assert.equal(await installTool(flat.name, flat.tool), path.join(flat.dir, 'tool'));
  assert.equal(toolInstalled(flat.name, flat.tool), true);
});

test('AC 3: a wrong checksum is refused before any write', async () => {
  const bad = serve(tarGz([{ name: 'pi/pi', body: 'pi' }]), 'pi/pi', 'f'.repeat(64));
  await assert.rejects(installTool(bad.name, bad.tool), /checksum mismatch/);
  assert.deepEqual(fs.existsSync(bad.dir) ? fs.readdirSync(bad.dir) : [], []);
});

test('AC 3: an archive entry that leaves the install folder is refused by name, and nothing is extracted', async () => {
  for (const entry of ['../escape', 'pi/../../escape', '/escape-abs']) {
    const evil = serve(tarGz([{ name: 'pi/pi', body: 'pi' }, { name: entry, body: 'out' }]), 'pi/pi');
    await assert.rejects(installTool(evil.name, evil.tool), (e) => e.message.includes(`"${entry}"`) && /leaves the install folder/.test(e.message));
    assert.equal(fs.existsSync(path.join(STORE, evil.name)), false, `${entry}: no version folder, archive or extracted file is left`);
    assert.equal(fs.existsSync(path.join(STORE, 'escape')), false);
    assert.deepEqual(fs.readdirSync(STORE).filter((name) => name.startsWith('.')), [], `${entry}: no working folder is left`);
  }
});

test('AC 4: validate accepts a bin of one wrapper folder plus a file name and refuses any other path', () => {
  const manifest = (bin, asset = 'pi.tar.gz') => ({
    name: 'p', version: '1.0.0',
    components: { pi: { kind: 'tool', source: { type: 'github-release', repo: 'a/b', constraint: '1.0.0' }, assets: { 'linux-x64': asset }, bin: { 'linux-x64': bin } } },
  });
  assert.doesNotThrow(() => validate(manifest('pi/pi')));
  assert.doesNotThrow(() => validate(manifest('pi')));
  for (const bin of ['../x', '/x', 'C:x', 'a/b/c', '', '.', '..', 'pi/..', 'a\\b']) {
    assert.throws(() => validate(manifest(bin)), new RegExp(`pi: bin\\.linux-x64 ${JSON.stringify(bin).replace(/[\\.]/g, '\\$&')} must be a file name or one folder and a file name`), bin);
  }
  assert.throws(() => validate(manifest('pi', 'a/b')), /pi: assets\.linux-x64 "a\/b" must be a bare file name/);
});

// The Archon, Claude and Codex queries are replaced, so no test starts another program.
function doctorRow(enabled, provider = 'claude') {
  const project = fs.mkdtempSync(path.join(TEST_TMP, 'pi-doctor-'));
  const id = 'dev-harness-1.0.0';
  const dir = path.join(project, `.harness/releases/${id}`);
  writeFile(path.join(dir, 'policy.md'), 'Synthetic policy.\n');
  const tool = (name, version, bin) => ({ version, repo: `x/${name}`, tag: `v${version}`, assets: { [plat]: { name: `${name}.tar.gz`, sha256: 'a'.repeat(64) } }, bin: { [plat]: bin } });
  const release = {
    archon: { models: { demo: { plan: { provider, model: 'demo' } } } },
    id, content: treeHash(dir, walk(dir)), agents: ['codex'], skills: {},
    components: { archon: { kind: 'tool', version: '0.17.2' }, pi: { kind: 'tool', version: '1.8.0', enabled } },
    tools: { archon: tool('archon', '0.17.2', 'archon'), pi: tool('pi', '1.8.0', 'pi/pi') },
  };
  writeJson(path.join(dir, 'release.json'), release);
  writeJson(path.join(project, '.harness/active.json'), { release: id });
  const report = doctor(project, {
    env: process.env,
    probe: {
      onPath: () => false, auth: () => ({ claude: false, codex: false }), plugins: () => [], codexTrusted: () => false,
      claudeHook: () => null, local: () => readLocal(project), toolInstalled: (name) => name === 'pi', jevLauncher: () => null,
    },
    external: { spend: () => ({ usd: 0, tokens: 0, runs: 0, dayUsd: 0, dayTokens: 0 }), projects: () => [] },
  });
  const lines = [];
  const log = console.log;
  console.log = (...args) => lines.push(args.join(' '));
  try { printDoctor(report); } finally { console.log = log; }
  const line = lines.find((s) => s.startsWith('Pi workflows:'));
  assert.ok(line?.includes(provider === 'pi' ? 'use Archon' : 'not mapped'), line);
  assert.match(line, /bundled Pi adapter.*optional CLI/);
  return report.components.find((c) => c.id === 'pi');
}

test('AC 5: the doctor pi row names the pinned CLI apart from Archon\'s bundled Pi adapter, or reads disabled', () => {
  const on = doctorRow(true);
  assert.equal(on.installed, true);
  assert.match(on.active, /pinned Pi CLI 1\.8\.0/);
  assert.match(on.active, /Archon's bundled Pi adapter is separate/);
  assert.equal(doctorRow(false).active, 'disabled');
  assert.equal(doctorRow(false, 'pi').active, 'disabled');
});
