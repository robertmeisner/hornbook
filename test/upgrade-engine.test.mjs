// DH-2674: hb upgrade downloads the tools the new release pins and this computer lacks before it checks the release, and
// registers the AI providers of a new engine once the release is active, so one command finishes the upgrade.
// Projects are plain folders with a hand-made lock; the engine is a few bytes, fetch is a stub and no test asks the network.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test, { before } from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { preloadEnv } from './runtime-fakes.cjs';
import { placeStandIn } from './stand-in-binary.mjs';
import { engineHome, PROVIDER_RECEIPTS } from '../src/archon-home.mjs';
import { lockPath, manifestPath, statePath } from '../src/names.mjs';
import { readActive } from '../src/project.mjs';
import { toolInstalled, toolPath } from '../src/tools.mjs';
import { readJson, runAsync, sha256, writeJson } from '../src/util.mjs';
import { formatUpgrade, upgrade, upgradeExitCode } from '../src/upgrade.mjs';

const root = path.resolve(import.meta.dirname, '..');
const plat = `${process.platform}-${process.arch}`;
const BIN = process.platform === 'win32' ? 'archon.exe' : 'archon';
const OLD = '0.20.1', NEW = '0.20.2';
const BYTES = Buffer.from('engine-bytes');
const URL_NEW = `https://github.com/someone/engine/releases/download/v${NEW}/${BIN}`;
const replay = () => ({ ok: true, changes: [], fingerprint: null });
let template, n = 0;

process.env.ARCHON_HOME = path.join(TEST_TMP, 'archon-home');

const engine = (version) => ({ version, bin: { [plat]: BIN } });
// The manifest and the lock both name the version, so a locked upgrade needs no lookup.
function pin(dir, version) {
  const manifest = readJson(manifestPath(dir));
  manifest.components.archon.source.constraint = version;
  writeJson(manifestPath(dir), manifest);
  writeJson(lockPath(dir), { components: { archon: {
    kind: 'tool', source: manifest.components.archon.source, version, tag: `v${version}`, commit: 'a'.repeat(40),
    assets: { [plat]: { name: BIN, sha256: sha256(BYTES) } }, license: 'MIT',
  } } });
}

before(async () => {
  process.env.HB_HOME = path.join(TEST_TMP, 'home-template');
  template = path.join(TEST_TMP, 'template');
  fs.cpSync(path.join(root, 'components/policy'), path.join(template, 'policy'), { recursive: true });
  writeJson(path.join(template, 'package.json'), { name: 'engine', version: '1.0.0' });
  writeJson(manifestPath(template), {
    name: 'engine', version: '1.0.0', agents: ['claude'], checks: { test: 'true' },
    components: {
      policy: { kind: 'policy', source: { type: 'local', path: 'policy' } },
      archon: { kind: 'tool', source: { type: 'github-release', repo: 'someone/engine', constraint: OLD }, assets: { [plat]: BIN }, bin: { [plat]: BIN } },
    },
  });
  pin(template, OLD);
  placeStandIn(toolPath('archon', engine(OLD)));
  const first = await upgrade(template, { locked: true, validate: () => ({ ok: true, results: [] }), replay, exec: () => {} });
  assert.equal(first.activated, true, first.message);
});

// A project on the old engine whose lock now pins the new one, with its own tool store and engine homes.
function project() {
  const base = path.join(TEST_TMP, `p-${++n}`);
  process.env.HB_HOME = path.join(base, 'home');
  process.env.ARCHON_HOME = path.join(base, 'archon-home');
  const dir = path.join(base, 'project');
  fs.cpSync(template, dir, { recursive: true });
  pin(dir, NEW);
  // A changed pin alone changes no release content, so the policy changes too, as a real harness update does.
  fs.appendFileSync(path.join(dir, 'policy/policy.md'), '\n- Changed since the release.\n');
  return dir;
}
const FILES = (dir) => [manifestPath(dir), lockPath(dir), path.join(dir, 'package.json'), statePath(dir, 'active.json')];
const snap = (dir) => FILES(dir).map((f) => fs.readFileSync(f, 'utf8'));

// One ordered log of what hb said, what it fetched and which checks and engine calls ran.
function world(t, { status = 200, body = BYTES, failAdd = false } = {}) {
  const log = [];
  t.mock.method(console, 'error', (line) => log.push(`said: ${line}`));
  t.mock.method(globalThis, 'fetch', async (url, { method = 'GET' } = {}) => {
    log.push(`${method} ${url}`);
    return { ok: status === 200, status, headers: { get: () => String(body.length) }, arrayBuffer: async () => new Uint8Array(body).buffer };
  });
  // Answers as validateRelease does for a release whose engine is not in the store.
  const validate = () => {
    const ok = toolInstalled('archon', engine(NEW));
    log.push(`checks: engine ${ok ? 'installed' : 'missing'}`);
    return { ok, results: [{ name: 'archon validate', ok, detail: ok ? '' : 'Archon is not installed; run hb tools' }] };
  };
  const exec = (bin, args) => {
    log.push(`exec: ${args.join(' ')}`);
    if (failAdd) throw new Error('the registry\nanswered 503');
  };
  const last = [];
  return { log, last, opts: { locked: true, bump: 'patch', validate, replay, exec, lastLine: (line) => last.push(line) } };
}

test('an upgrade downloads the engine the new release pins before it checks it', async (t) => {
  for (const activateNow of [true, false]) {
    const dir = project(), was = readActive(dir).release;
    const w = world(t);
    const r = await upgrade(dir, { ...w.opts, activateNow });
    assert.deepEqual(r.failed ?? [], []);
    assert.deepEqual(w.log.slice(0, 4), [
      `HEAD ${URL_NEW}`,
      `said: hb: fetching archon ${NEW}: ${BIN}, ${BYTES.length} bytes, from ${URL_NEW} to ${path.dirname(toolPath('archon', engine(NEW)))}`,
      `GET ${URL_NEW}`,
      'checks: engine installed',
    ]);
    assert.equal(fs.readFileSync(toolPath('archon', engine(NEW)), 'utf8'), String(BYTES));
    assert.equal(r.activated, activateNow, r.message);
    assert.equal(readActive(dir).release, activateNow ? r.release : was);
    if (!activateNow) {
      assert.deepEqual(w.log.slice(4), [], 'a release that is not active registers nothing');
      assert.match(r.message, /hb activate \S+ switches to it.*then hb tools registers its AI providers \(claude, codex, pi\)/);
    }
    t.mock.restoreAll();
  }
});

test('a failed download activates nothing and says why', async (t) => {
  for (const [answer, cause] of [[{ status: 404 }, 'HTTP 404'], [{ body: Buffer.from('other bytes') }, `checksum mismatch for ${BIN}`]]) {
    const dir = project(), files = snap(dir), was = readActive(dir).release;
    const w = world(t, answer);
    const r = await upgrade(dir, w.opts);
    const text = formatUpgrade(r);
    assert.ok(text.includes(`could not install archon ${NEW}: `) && text.includes(cause), text);
    assert.ok(r.message.includes(`${was} stays active`), r.message);
    assert.equal(r.activated, false);
    assert.equal(upgradeExitCode(r), 1);
    assert.equal(w.log.some((line) => /^(checks|exec)/.test(line)), false, 'no check ran and nothing was registered');
    assert.deepEqual(snap(dir), files, 'manifest, lock, package metadata and the active release are byte-equal');
    assert.equal(toolInstalled('archon', engine(NEW)), false);
    t.mock.restoreAll();
  }
});

test('the providers of the new engine are registered after the activation', async (t) => {
  const dir = project();
  const ok = world(t);
  let activeAtAdd = null;
  const r = await upgrade(dir, { ...ok.opts, exec: (bin, args) => { activeAtAdd = readActive(dir).release; return ok.opts.exec(bin, args); } });
  assert.deepEqual(ok.log.filter((line) => line.startsWith('exec')), ['exec: provider add claude codex pi']);
  assert.equal(activeAtAdd, r.release, 'the release was active before the engine was asked');
  assert.deepEqual(ok.last, []);
  t.mock.restoreAll();

  const failing = project(), bad = world(t, { failAdd: true });
  const f = await upgrade(failing, bad.opts);
  assert.equal(f.activated, true, f.message);
  assert.equal(readActive(failing).release, f.release, 'the new release stays active');
  assert.deepEqual(bad.last, [`${f.release} is active, but the AI providers of its engine are not all registered: the registry answered 503; finish it with: hb tools`]);
  assert.deepEqual(f.providers, { registered: false, error: 'the registry answered 503' });
  assert.equal(upgradeExitCode(f), 0);
  t.mock.restoreAll();

  // A registration hb refuses is said too: here the engine's home names a claude provider that lies outside it.
  const refusing = project(), no = world(t);
  const receipt = path.join(engineHome(NEW), ...PROVIDER_RECEIPTS, 'provider-claude/receipt.json');
  writeJson(receipt, { descriptor: { id: 'claude', protocol: 3 }, tag: `v${NEW}`, manifest: { name: 'provider-claude', kind: 'provider', executable: '../'.repeat(20) + 'elsewhere/claude' } });
  const g = await upgrade(refusing, no.opts);
  assert.equal(readActive(refusing).release, g.release);
  assert.equal(no.log.some((line) => line.startsWith('exec')), false);
  assert.match(no.last.join('\n'), /provider registration refused: .*finish it with: hb tools$/);
});

// The command itself prints what the release changes after the upgrade's own report, so its last line is read from a real run.
test('hb upgrade ends with the line that names hb tools when the engine refuses to add a provider', { skip: !!process.env.HB_TEST_BIN && 'fakes the engine through a preload, which a compiled hb does not read' }, () => {
  const dir = project();
  placeStandIn(toolPath('archon', engine(NEW)));
  const shim = path.join(path.dirname(dir), 'engine.cjs');
  fs.writeFileSync(shim, `
    const path = require('node:path');
    globalThis.fetch = () => { throw new Error('unexpected network request'); };
    if (path.basename(process.env.HB_STAND_IN ?? process.execPath) === ${JSON.stringify(BIN)}) {
      const args = process.argv.slice(1).map((arg) => path.basename(arg));
      if (args[0] === 'workflow') console.log('{"runs":[],"total":0}');
      else if (args[0] === 'project') console.log('{"projects":[]}');
      else { console.error('no provider today'); process.exit(3); }
      process.exit(0);
    }
  `);
  const both = path.join(path.dirname(dir), 'output.txt');
  const out = fs.openSync(both, 'a');
  try {
    const run = spawnSync(process.execPath, [path.join(root, 'bin/hb.mjs'), 'upgrade', '--locked', '--bump', 'patch', '--no-probe', '--project', dir], {
      cwd: TEST_TMP, stdio: ['ignore', out, out], windowsHide: true, env: { ...process.env, ...preloadEnv(shim, process.env) },
    });
    const text = fs.readFileSync(both, 'utf8');
    assert.equal(run.status, 0, text);
    assert.match(text.trimEnd().split(/\r?\n/).at(-1), /^engine-1\.\d+\.\d+ is active, but .*no provider today.*; finish it with: hb tools$/, text);
  } finally { fs.closeSync(out); }
});

test('the checks accept only the missing providers the upgrade is about to register', async (t) => {
  const dir = project(), w = world(t);
  const issue = (id, level = 'warning') => ({ level, field: 'provider', message: `Provider '${id}' is not installed. Add it with: archon provider add ${id}` });
  const kept = [issue('someone-else'), issue('codex', 'error'), { level: 'warning', field: 'model', message: 'unknown model' }];
  // A file named validate, so the stand-in is called with the arguments validateRelease gives the engine.
  fs.writeFileSync(path.join(path.dirname(dir), 'validate'), `console.log(${JSON.stringify(JSON.stringify({ results: [{ workflowName: 'a', valid: true, issues: [issue('codex'), ...kept] }] }))})`);
  let seen;
  const validate = async (release, runCommand = runAsync) => {
    const res = await runCommand(process.execPath, ['validate', 'workflows', '--json'], { cwd: path.dirname(dir), allowFail: true });
    seen = JSON.parse(res.stdout).results[0].issues;
    return w.opts.validate(release);
  };
  await upgrade(dir, { ...w.opts, validate });
  assert.deepEqual(seen, kept);
});

test('a landing release downloads and registers nothing', async (t) => {
  const dir = project(), was = readActive(dir).release, w = world(t);
  const r = await upgrade(dir, { ...w.opts, fetchTools: false });
  assert.equal(r.activated, false);
  assert.equal(readActive(dir).release, was);
  assert.deepEqual(w.log, ['checks: engine missing']);
});
