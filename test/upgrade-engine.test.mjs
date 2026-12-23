// DH-2674: before hb upgrade checks a release, it downloads the tools the release pins and this computer lacks and
// registers the AI providers its engine lacks, so one command finishes the upgrade and the checks see the real engine.
// Projects are plain folders with a hand-made lock; the engine is a few bytes, fetch is a stub and no test asks the network.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test, { before } from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { placeStandIn } from './stand-in-binary.mjs';
import { engineHome, PROVIDER_RECEIPTS } from '../src/archon-home.mjs';
import { lockPath, manifestPath, statePath } from '../src/names.mjs';
import { readActive } from '../src/project.mjs';
import { toolInstalled, toolPath } from '../src/tools.mjs';
import { readJson, sha256, writeJson } from '../src/util.mjs';
import { formatUpgrade, upgrade, upgradeExitCode } from '../src/upgrade.mjs';
import { validateRelease } from '../src/validate.mjs';

const root = path.resolve(import.meta.dirname, '..');
const plat = `${process.platform}-${process.arch}`;
const BIN = process.platform === 'win32' ? 'archon.exe' : 'archon';
const OLD = '0.20.1', NEW = '0.20.2';
const BYTES = Buffer.from('engine-bytes');
const URL_NEW = `https://github.com/someone/engine/releases/download/v${NEW}/${BIN}`;
const ADVICE = 'run hb upgrade again, it fetches only what is missing';
const FLOW = `# hb:about Ships it.
name: ship
description: ship it
provider: codex
model: m
effort: high
nodes:
  - id: gate # hb:gate
    # hb:about Starts.
    bash: echo ok
  - id: draft
    # hb:about Writes it.
    depends_on: [gate]
    context: fresh
    prompt: write it
`;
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
  fs.mkdirSync(path.join(template, 'flows/ship'), { recursive: true });
  fs.writeFileSync(path.join(template, 'flows/ship/ship.yaml'), FLOW);
  writeJson(path.join(template, 'package.json'), { name: 'engine', version: '1.0.0' });
  writeJson(manifestPath(template), {
    name: 'engine', version: '1.0.0', agents: ['claude'], checks: { test: 'true' },
    archon: { provider: 'codex', model: 'm', effort: 'high' },
    // A profile's providers are read from the release's own files, which are only built when the providers are registered.
    providerProfiles: { profiles: { sub: { mapping: { default: 'claude/m high' }, accounts: { claude: { claudeConfigDir: path.join(TEST_TMP, 'claude-sub') } } } }, allowed: ['sub'] },
    components: {
      policy: { kind: 'policy', source: { type: 'local', path: 'policy' } },
      workflows: { kind: 'workflows', source: { type: 'local', path: 'flows' } },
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

// What Archon 0.20.2 answered for a Codex step with a spend limit, without its provider and with it.
const missing = (id) => ({ level: 'warning', field: 'provider', nodeId: 'draft', message: `Provider '${id}' is not installed. Add it with: archon provider add ${id}`, hint: 'Install the provider, or point the tier, `@alias` or `provider:` the node uses at an installed one.' });
const REFUSED = { level: 'error', nodeId: 'draft', field: 'maxBudgetUsd', message: "Node 'draft' (provider 'codex') names maxBudgetUsd, but that provider cannot honour what the node names. Remove the field from the node or use a provider whose capability is true (see the provider capability matrix)." };

// One ordered log of what hb said, what it fetched and which engine calls ran. The checks are hb's own; only the engine
// they start is a stand-in, which knows the providers the home it is given holds.
function world(t, { status = 200, body = BYTES, broken = null, failAdd = false } = {}) {
  const log = [];
  t.mock.method(console, 'error', (line) => log.push(`said: ${line}`));
  t.mock.method(globalThis, 'fetch', async (url, { method = 'GET' } = {}) => {
    log.push(`${method} ${url}`);
    return { ok: status === 200, status, headers: { get: () => String(body.length) }, arrayBuffer: async () => { if (broken) throw new Error(broken); return new Uint8Array(body).buffer; } };
  });
  const receipt = (home, id) => path.join(home, ...PROVIDER_RECEIPTS, `provider-${id}`, 'receipt.json');
  const exec = (bin, args, { env }) => {
    log.push(`exec: ${args.join(' ')}`);
    assert.equal(bin, toolPath('archon', engine(NEW)));
    if (failAdd) throw new Error('the registry answered 503');
    for (const id of args.slice(2)) writeJson(receipt(env.ARCHON_HOME, id), { tag: `v${NEW}`, manifest: { name: `provider-${id}`, kind: 'provider', executable: id }, files: [], descriptor: { id, protocol: 8 } });
  };
  const check = async (bin, args, { env }) => {
    log.push('checks');
    assert.equal(bin, toolPath('archon', engine(NEW)));
    const cwd = args[args.indexOf('--cwd') + 1];
    const id = path.basename(cwd).startsWith('hb-validate-variant-') ? 'claude' : 'codex';
    const flow = fs.readFileSync(path.join(cwd, '.archon/workflows/hornbook/ship/ship.yaml'), 'utf8');
    const issues = !fs.existsSync(receipt(env.ARCHON_HOME, id)) ? [missing(id)] : id === 'codex' && flow.includes('maxBudgetUsd') ? [REFUSED] : [];
    const valid = !issues.some((i) => i.level === 'error');
    return { ok: valid, status: valid ? 0 : 1, stdout: JSON.stringify({ results: [{ workflowName: 'ship', valid, issues }] }), stderr: '' };
  };
  return { log, opts: { locked: true, bump: 'patch', validate: (dir) => validateRelease(dir, check), replay, exec } };
}

test('an upgrade downloads the engine the new release pins before it checks it', async (t) => {
  for (const activateNow of [true, false]) {
    const dir = project(), was = readActive(dir).release;
    const w = world(t);
    const r = await upgrade(dir, { ...w.opts, activateNow });
    assert.deepEqual(r.failed ?? [], []);
    assert.deepEqual(w.log.slice(0, 3), [
      `HEAD ${URL_NEW}`,
      `said: hb: fetching archon ${NEW}: ${BIN}, ${BYTES.length} bytes, from ${URL_NEW} to ${path.dirname(toolPath('archon', engine(NEW)))}`,
      `GET ${URL_NEW}`,
    ]);
    assert.ok(w.log.includes('checks'), 'the new engine checked the workflows');
    assert.equal(fs.readFileSync(toolPath('archon', engine(NEW)), 'utf8'), String(BYTES));
    assert.equal(r.activated, activateNow, r.message);
    assert.equal(readActive(dir).release, activateNow ? r.release : was);
    t.mock.restoreAll();
  }
});

// The upgrade stopped before the checks, says why with the advice to run it again, and left the project as it was.
async function stops(dir, w, ...said) {
  const files = snap(dir), was = readActive(dir).release;
  const r = await upgrade(dir, w.opts);
  const text = formatUpgrade(r);
  for (const part of [...said, `${was} stays active`]) assert.ok(text.includes(part), `${part} is missing in:\n${text}`);
  assert.equal(text.split(ADVICE).length, 2, `the advice is given once:\n${text}`);
  assert.doesNotMatch(text, /hb tools/);
  assert.equal(r.activated, false);
  assert.equal(upgradeExitCode(r), 1);
  assert.equal(w.log.includes('checks'), false, 'no check ran');
  assert.deepEqual(snap(dir), files, 'manifest, lock, package metadata and the active release are byte-equal');
}

test('a failed download activates nothing and says why', async (t) => {
  for (const [answer, cause] of [
    [{ status: 404 }, 'HTTP 404'],
    [{ body: Buffer.from('other bytes') }, `checksum mismatch for ${BIN}`],
    [{ broken: 'terminated' }, 'terminated'],
  ]) {
    const dir = project(), w = world(t, answer);
    await stops(dir, w, `could not install archon ${NEW}: `, cause);
    assert.equal(w.log.some((line) => line.startsWith('exec')), false, 'nothing was registered');
    assert.equal(toolInstalled('archon', engine(NEW)), false);
    t.mock.restoreAll();
  }
});

test('a failed registration activates nothing and says why', async (t) => {
  const dir = project();
  await stops(dir, world(t, { failAdd: true }), `could not register the AI providers codex, claude, pi with archon ${NEW}: the registry answered 503`);
  t.mock.restoreAll();

  // The advice holds: the next run downloads nothing again and finishes.
  const again = world(t);
  const r = await upgrade(dir, again.opts);
  assert.equal(r.activated, true, formatUpgrade(r));
  assert.equal(again.log.some((line) => /^(HEAD|GET)/.test(line)), false);
  t.mock.restoreAll();

  // A registration hb itself refuses stops the upgrade too: here the engine's home names a claude provider outside it.
  const refusing = project(), no = world(t);
  writeJson(path.join(engineHome(NEW), ...PROVIDER_RECEIPTS, 'provider-claude/receipt.json'),
    { descriptor: { id: 'claude', protocol: 3 }, tag: `v${NEW}`, manifest: { name: 'provider-claude', kind: 'provider', executable: '../'.repeat(20) + 'elsewhere/claude' } });
  await stops(refusing, no, `could not register the AI providers with archon ${NEW}: provider registration refused: provider claude's receipt`);
  assert.equal(no.log.some((line) => line.startsWith('exec')), false);
});

test('the providers of the new engine are registered before the checks', async (t) => {
  const steps = (w) => w.log.filter((line) => /^(exec|checks)/.test(line));
  // One check for the workflows and one for the provider profile's copy of them.
  const order = ['exec: provider add codex claude pi', 'checks', 'checks'];
  for (const activateNow of [true, false]) {
    const w = world(t);
    const r = await upgrade(project(), { ...w.opts, activateNow });
    assert.deepEqual(steps(w), order, formatUpgrade(r));
    assert.equal(r.activated, activateNow, formatUpgrade(r));
    t.mock.restoreAll();
  }

  const dir = project(), files = snap(dir), w = world(t);
  fs.writeFileSync(path.join(dir, 'flows/ship/ship.yaml'), FLOW.replace('    prompt:', '    maxBudgetUsd: 2\n    prompt:'));
  const r = await upgrade(dir, w.opts);
  assert.deepEqual(steps(w), order, formatUpgrade(r));
  assert.deepEqual(r.failed.map((f) => [f.name, f.detail]), [['archon validate ship', `ERROR [maxBudgetUsd] ${REFUSED.message}`]]);
  assert.ok(formatUpgrade(r).includes(REFUSED.message));
  assert.equal(upgradeExitCode(r), 1);
  assert.deepEqual(snap(dir), files);
});

test('a landing release downloads and registers nothing', async (t) => {
  const dir = project(), was = readActive(dir).release, w = world(t);
  const r = await upgrade(dir, { ...w.opts, fetchTools: false });
  assert.equal(r.activated, false);
  assert.equal(readActive(dir).release, was);
  assert.match(formatUpgrade(r), /Archon is not installed; run hb tools/);
  assert.deepEqual(w.log, []);
});
