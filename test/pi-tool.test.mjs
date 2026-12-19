// DH-1563: Pi is a pinned, checksum-verified tool a project opts in to. Its Unix archives unpack into a `pi/` folder,
// so a tool's executable may be one wrapper folder plus a file name; the installer refuses an archive entry that would
// leave the install folder. Fixture archives are written here from Node and served by a stubbed fetch: no network.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import zlib from 'node:zlib';
import { doctor, printDoctor } from '../src/doctor.mjs';
import { validate } from '../src/manifest.mjs';
import { lockPath } from '../src/names.mjs';
import { readLocal } from '../src/project.mjs';
import { installTool, toolInstalled, toolPath } from '../src/tools.mjs';
import { readJson, sha256, storeDir, treeHash, walk, writeFile, writeJson } from '../src/util.mjs';
import { TEST_TMP } from './temp-root.mjs';

const repoRoot = path.resolve(import.meta.dirname, '..');
const HOME = path.join(TEST_TMP, 'pi-home');
process.env.HB_HOME = HOME;
const STORE = path.join(storeDir(), 'tools');
const plat = `${process.platform}-${process.arch}`;

// One ustar header plus the padded body per entry, then two zero blocks, gzipped.
function tarGz(entries) {
  const blocks = [];
  for (const { name, body = '', type = '0', mode = 0o755 } of entries) {
    const data = Buffer.from(body);
    const h = Buffer.alloc(512);
    h.write(name, 0, 100);
    h.write(`${mode.toString(8).padStart(7, '0')}\0`, 100);
    h.write('0000000\0', 108);
    h.write('0000000\0', 116);
    h.write(`${data.length.toString(8).padStart(11, '0')}\0`, 124);
    h.write('00000000000\0', 136);
    h.write('        ', 148);
    h.write(type, 156);
    h.write('ustar\0', 257);
    h.write('00', 263);
    let sum = 0;
    for (const b of h) sum += b;
    h.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148);
    blocks.push(h, data, Buffer.alloc((512 - (data.length % 512)) % 512));
  }
  blocks.push(Buffer.alloc(1024));
  return zlib.gzipSync(Buffer.concat(blocks));
}

let served;
globalThis.fetch = async (url) => {
  const body = served.get(url);
  if (!body) return { ok: false, status: 404 };
  return { ok: true, status: 200, arrayBuffer: async () => body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength) };
};

let n = 0;
// A pinned tool whose one asset for this platform is the given archive; `sum` overrides the pinned digest.
function serve(bytes, bin, sum = sha256(bytes)) {
  const name = `fixture-${++n}`;
  const tool = { version: '1.8.0', repo: 'fixture/pi', tag: 'v1.8.0', assets: { [plat]: { name: `${name}.tar.gz`, sha256: sum } }, bin: { [plat]: bin } };
  served = new Map([[`https://github.com/fixture/pi/releases/download/v1.8.0/${name}.tar.gz`, bytes]]);
  return { name, tool, dir: path.join(STORE, name, '1.8.0') };
}

test('AC 1: the shipped profile pins Pi 1.10.0 off, this repository opts in, and the lock holds the three release digests', () => {
  const pi = readJson(path.join(repoRoot, 'profiles/default/hornbook.json')).components.pi;
  assert.equal(pi.kind, 'tool');
  assert.equal(pi.enabled, false);
  assert.deepEqual(pi.source, { type: 'github-release', repo: 'earendil-works/pi', constraint: '1.10.0' });
  assert.equal(pi.checksums, 'SHA256SUMS');
  assert.deepEqual(pi.assets, { 'win32-x64': 'pi-windows-x64.zip', 'linux-x64': 'pi-linux-x64.tar.gz', 'darwin-arm64': 'pi-darwin-arm64.tar.gz' });
  assert.deepEqual(pi.bin, { 'win32-x64': 'pi.exe', 'linux-x64': 'pi/pi', 'darwin-arm64': 'pi/pi' });
  assert.deepEqual(readJson(path.join(repoRoot, 'hornbook.json')).components.pi, { enabled: true });
  const lock = readJson(lockPath(repoRoot)).components.pi;
  assert.equal(lock.version, '1.10.0');
  assert.equal(lock.tag, 'v1.10.0');
  assert.deepEqual(Object.fromEntries(Object.entries(lock.assets).map(([p, a]) => [p, a.sha256])), {
    'win32-x64': 'ebfb395df6253aebf410f1efb27c8bc763d126b525f6a6b0adef6b952e5761cb',
    'linux-x64': '9d3ab63c88f9974b74526b206592f50b2ef6e5858a5016d174a0234b28a6bd82',
    'darwin-arm64': 'f62b267c3f5a47b5cf2c560f883b599f530be1729e5a33b4df4769e9b32b1f8f',
  });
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
    assert.deepEqual(fs.readdirSync(evil.dir), [], `${entry}: no archive or extracted file is left`);
    assert.equal(fs.existsSync(path.join(STORE, 'escape')), false);
    assert.equal(fs.existsSync(path.join(STORE, evil.name, 'escape')), false);
    assert.equal(fs.existsSync(path.join(evil.dir, 'escape-abs')), false);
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
