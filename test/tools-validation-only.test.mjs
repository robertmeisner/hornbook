import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { builderIdentity } from '../src/build.mjs';
import { PROVIDER_RECEIPTS } from '../src/archon-home.mjs';
import { hostPlatform, providerGap, toolPath } from '../src/tools.mjs';
import { sha256, writeFile, writeJson } from '../src/util.mjs';
import { nodeProgram } from './runtime-fakes.cjs';
import { removeFolder } from './remove-folder.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { sealRelease } from './release-fixture.mjs';

const cli = path.resolve(import.meta.dirname, '../bin/hb.mjs');
const version = '0.20.2';
const asset = '#!/bin/sh\nexit 1\n';
const pin = name => ({
  version, repo: 'fixture/' + name, tag: 'v' + version,
  assets: { [hostPlatform()]: { name, sha256: sha256(asset) } }, bin: { [hostPlatform()]: name },
});
const release = {
  id: 'test', archon: { providers: ['claude', 'codex'] }, components: { pi: { enabled: false } },
  tools: { archon: pin('archon'), rtk: pin('rtk'), pi: pin('pi') },
};

function workspace(t, corrupt = false, agent = false) {
  const root = fs.mkdtempSync(path.join(TEST_TMP, 'hb-validator-'));
  t.after(() => removeFolder(root));
  const project = path.join(root, 'project');
  const env = {
    PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, HOME: root, USERPROFILE: root,
    HB_HOME: path.join(root, 'store'), ARCHON_HOME: path.join(root, 'archon'),
    GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: path.join(root, 'gitconfig'),
    TMPDIR: root, TEMP: root, TMP: root,
  };
  if (agent) {
    // An agent's shell that calls hb, in the process table the test seam of src/agent-session.mjs reads.
    Object.assign(env, { NODE_TEST_CONTEXT: 'child', HB_PROC_ROOT: path.join(root, 'proc'), HB_PROC_START: '300' });
    for (const [pid, parent, name] of [[300, 200, 'bash'], [200, 1, 'claude']]) {
      writeFile(path.join(env.HB_PROC_ROOT, String(pid), 'cmdline'), `${name}\0`);
      writeFile(path.join(env.HB_PROC_ROOT, String(pid), 'stat'), `${pid} (${name}) S ${parent} ${'0 '.repeat(17)}7 0 0\n`);
    }
  }
  writeFile(env.GIT_CONFIG_GLOBAL, '[maintenance]\n auto = false\n[gc]\n auto = 0\n');
  execFileSync('git', ['init', '-q', project], { env, windowsHide: true });
  writeJson(path.join(project, '.hornbook/active.json'), { release: release.id, builder: builderIdentity() });
  writeJson(path.join(project, '.hornbook/releases/test/release.json'), release);
  sealRelease(path.join(project, '.hornbook/releases/test'));
  const tools = { archon: toolPath('archon', release.tools.archon, env), rtk: toolPath('rtk', release.tools.rtk, env) };
  const home = path.join(env.ARCHON_HOME, 'hornbook-engines', version);
  const log = path.join(root, 'calls');
  const shim = path.join(root, 'offline.cjs');
  writeFile(shim, `
    const fs = require('node:fs'), path = require('node:path'), assert = require('node:assert/strict');
    const record = entry => fs.appendFileSync(${JSON.stringify(log)}, entry + '\\n');
    global.fetch = async (url, { method = 'GET' } = {}) => {
      record(method + ' ' + url);
      assert.ok(['archon', 'rtk'].some(name => url === 'https://github.com/fixture/' + name + '/releases/download/v${version}/' + name));
      return new Response(${JSON.stringify(corrupt ? 'damaged' : asset)});
    };
    const cp = process.getBuiltinModule('node:child_process');
    const spawn = cp.spawnSync;
    cp.spawnSync = (file, args, opts) => {
      // A registration starts Archon by way of a script that puts its process on record (DH-3100).
      if (path.basename(args?.[0] ?? '') === 'registration-start.mjs') [, , file, ...args] = args;
      if (file !== ${JSON.stringify(tools.archon)}) return spawn(file, args, opts);
      record(args.join(' '));
      assert.deepEqual(args, ['provider', 'add', 'claude', 'codex', 'pi']);
      assert.equal(opts.env.ARCHON_HOME, ${JSON.stringify(home)});
      for (const id of args.slice(2)) {
        const dir = path.join(opts.env.ARCHON_HOME, ...${JSON.stringify(PROVIDER_RECEIPTS)}, 'provider-' + id);
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(path.join(dir, 'receipt.json'), JSON.stringify({ tag: 'v${version}', descriptor: { id, protocol: 8 } }));
      }
      return { status: 0, stdout: '', stderr: '' };
    };
    require('node:module').syncBuiltinESMExports();
  `);
  const run = (...args) => {
    const start = performance.now();
    const res = spawnSync(nodeProgram(), ['--require', shim, cli, 'tools', ...args], {
      env, cwd: project, encoding: 'utf8', windowsHide: true,
    });
    const output = [res.status, res.stdout, res.stderr].join(' ').replaceAll(root, '<scratch>');
    t.diagnostic('tools ' + args.join(' ') + ' ' + Math.round(performance.now() - start) + ' ms ' + output);
    return res;
  };
  const calls = () => fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n') : [];
  const empty = (beforeSetup = false) => {
    if (beforeSetup) assert.equal(fs.existsSync(env.HB_HOME), false);
    assert.equal(fs.existsSync(path.join(env.HB_HOME, '.hornbook/tools')), false);
    assert.equal(fs.existsSync(env.ARCHON_HOME), false);
  };
  return { run, tools, calls, empty, home, gap: () => providerGap(project, release, env) };
}

const flag = '--validation-only';
function prepare(w) {
  const result = w.run(flag);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), { mode: 'validation-only', providers: 'skipped', tools: w.tools });
  assert.equal(fs.existsSync(w.home), false);
  for (const file of Object.values(w.tools)) assert.equal(fs.readFileSync(file, 'utf8'), asset);
  assert.deepEqual(w.calls().map(line => line.split(' ')[0]), ['HEAD', 'HEAD', 'GET', 'GET']);
}

test('cold CLI installs enabled pins without ordinary provider registration', t => {
  const validation = workspace(t);
  const ordinary = workspace(t);
  prepare(validation);
  const result = ordinary.run();
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), ordinary.tools);
  assert.deepEqual(ordinary.calls(), [...validation.calls(), 'provider add claude codex pi']);
  assert.equal(fs.existsSync(validation.home), false);
});

test('cold checksum failure installs no tools or providers', t => {
  const w = workspace(t, true);
  const result = w.run(flag);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /archon: checksum mismatch/);
  w.empty();
});

test('--ref HEAD conflicts before setup', t => {
  const w = workspace(t);
  const result = w.run(flag, '--ref', 'HEAD');
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /--validation-only.*--ref/);
  assert.deepEqual(w.calls(), []);
  w.empty(true);
});

test('recovery requires ordinary tools to fill the preflight provider gap', t => {
  const w = workspace(t);
  prepare(w);
  assert.deepEqual(w.gap().missing, release.archon.providers);
  const result = w.run();
  assert.equal(result.status, 0, result.stderr);
  assert.equal(w.calls().at(-1), 'provider add claude codex pi');
  assert.equal(w.gap(), null);
});

test('DH-2854: an agent session installs the validation tools before hb start, and ordinary tools still refuse', t => {
  const w = workspace(t, false, true);
  const refused = w.run();
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /has not read how the harness works/);
  assert.deepEqual(w.calls(), []);
  prepare(w);
});
