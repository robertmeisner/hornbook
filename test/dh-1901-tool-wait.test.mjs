// DH-1901: a task whose own change moves a tool pin to a version this machine lacks does not land until that version is
// installed; a branch whose lock differs only because the target moved lands as before. The lane fixture is a real
// backlog with DH-1 and DH-2 at VERIFY; the hb store is a temporary HB_HOME and every download is a stubbed fetch.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { git, task } from './backlog-helpers.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { COORD, fixture } from './lane-fixture.mjs';
import { laneDrop, lanePrep, laneStatus } from '../src/lane.mjs';
import { journals, launchIntegrate } from '../src/integrate.mjs';
import { pumpCycle } from '../src/pump.mjs';
import { PROVIDER_RECEIPTS } from '../src/archon-home.mjs';
import * as tools from '../src/tools.mjs';
import { sealRelease } from './release-fixture.mjs';

process.env.HB_HEAVY_CHECKS = '0';

const PLATFORM = tools.hostPlatform();
const BYTES = Buffer.from('#!/bin/sh\necho archon\n');
const SHA = createHash('sha256').update(BYTES).digest('hex');
const lock = (version) => `${JSON.stringify({ lockVersion: 1, components: { archon: { kind: 'tool', source: { type: 'github-release', repo: 'x/archon', constraint: version }, version, tag: `v${version}`, assets: { [PLATFORM]: { name: 'archon', sha256: SHA } } } } }, null, 2)}\n`;
// The active release pins archon 0.17.2; its entry gives the executable path the lock does not hold.
const RELEASE = { id: 'test', tools: { archon: { version: '0.17.2', repo: 'x/archon', tag: 'v0.17.2', assets: { [PLATFORM]: { name: 'archon', sha256: SHA } }, bin: { [PLATFORM]: 'archon' } } }, components: { archon: { kind: 'tool', enabled: true } } };
// A store of its own for each case, empty until a case puts a version in it.
const store = () => {
  process.env.HB_HOME = fs.mkdtempSync(path.join(TEST_TMP, 'hb-home-'));
  process.env.ARCHON_HOME = path.join(process.env.HB_HOME, 'archon-home');
};
const providers = ['claude', 'codex', 'pi'];
const receipt = (id) => {
  const dir = path.join(process.env.ARCHON_HOME, 'hornbook-engines/0.18.0', ...PROVIDER_RECEIPTS, 'provider-' + id);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'receipt.json'), JSON.stringify({ descriptor: { id }, tag: 'v0.18.0' }));
};
const install = (version) => {
  const dir = path.join(process.env.HB_HOME, '.hornbook/tools/archon', version);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'archon'), BYTES);
};
// DH-1's own change moves archon from 0.17.2 to 0.18.0; DH-2 leaves the lock as the fixture commit holds it.
const UPGRADE = { lock: lock('0.17.2'), adds: { 'DH-1': { 'harness.lock.json': lock('0.18.0') } } };
const project = (opts) => {
  store();
  const p = fixture(opts);
  fs.writeFileSync(path.join(p.project, '.harness/releases/test/release.json'), JSON.stringify(RELEASE));
  sealRelease(path.join(p.project, '.harness/releases/test'));
  return p;
};
// origin's main moves on to a commit whose lock pins `version`, as a landing of another task would.
const moveTarget = (p, version) => {
  fs.writeFileSync(path.join(p.project, 'harness.lock.json'), lock(version));
  git(p.project, 'commit', '-qam', `pin archon ${version}`);
  git(p.project, 'push', '-q', 'origin', 'main');
};
const reviewed = (p, id) => task(p.project, ['show', id, '--json']).derived.reviewedHead;
const preflight = (p, id) => launchIntegrate(p.project, { task: id, actor: COORD, listRuns: () => ({ runs: [] }), preflight: true });
const caught = (fn) => { try { fn(); } catch (e) { return e; } return null; };

test('lane prep leaves out a task whose pin waits for a download', () => {
  const p = project(UPGRADE);
  const rh = reviewed(p, 'DH-1');
  const prep = lanePrep(p.project, ['DH-1', 'DH-2']);
  assert.deepEqual(prep.steps.map((s) => s.task), ['DH-2'], prep.lines.join('\n'));
  const line = prep.lines.find((l) => l.startsWith('DH-1: left out: '));
  assert.ok(line?.includes('archon 0.18.0') && line.includes(`hb tools --ref ${rh}`), prep.lines.join('\n'));
  assert.deepEqual(prep.waiting.map(({ task: t, tool, version, ref, entry }) => [t, tool, version, ref, entry.version, entry.bin[PLATFORM]]), [['DH-1', 'archon', '0.18.0', rh, '0.18.0', 'archon']]);
});

test('integrate refuses tool-not-installed', () => {
  const p = project(UPGRADE);
  for (const opts of [{ preflight: true }, {}]) {
    const e = caught(() => launchIntegrate(p.project, { task: 'DH-1', actor: COORD, listRuns: () => ({ runs: [] }), ...opts }));
    assert.equal(e?.code, 'tool-not-installed', String(e?.message ?? 'the launch passed'));
    assert.match(e.message, /archon 0\.18\.0/);
    assert.deepEqual(journals(p.project), []);
    // The launch lock lives in integration/locks; no journal file sits beside it.
    const folder = path.join(p.project, '.harness/integration');
    assert.deepEqual(fs.existsSync(folder) ? fs.readdirSync(folder).filter((f) => f.endsWith('.json')) : [], []);
  }
  install('0.18.0');
  receipt('claude');
  const wait = caught(() => preflight(p, 'DH-1'));
  assert.match(wait?.message ?? '', /archon 0\.18\.0.*hb tools --ref/);
  receipt('codex');
  receipt('pi');
  assert.equal(preflight(p, 'DH-1'), null);
});

test('a target that moved is not a pin move', () => {
  // A branch cut before the target's upgrade: DH-2 holds 0.17.2, origin's main moved to 0.18.0, neither is installed.
  const before = project(UPGRADE);
  moveTarget(before, '0.18.0');
  assert.equal(preflight(before, 'DH-2'), null);
  const one = lanePrep(before.project, ['DH-2']);
  assert.deepEqual(one.steps.map((s) => s.task), ['DH-2'], one.lines.join('\n'));
  // A branch cut before a revert: both tasks hold 0.18.0, origin's main went back to 0.17.2, neither is installed.
  const reverted = project({ lock: lock('0.18.0') });
  moveTarget(reverted, '0.17.2');
  for (const id of ['DH-1', 'DH-2']) assert.equal(preflight(reverted, id), null, id);
  const both = lanePrep(reverted.project, ['DH-1', 'DH-2']);
  assert.deepEqual(both.steps.map((s) => s.task), ['DH-1', 'DH-2'], both.lines.join('\n'));
});

test('pump releases a tool wait once the tool is installed', async () => {
  const p = project(UPGRADE);
  const heads = { 'DH-1': reviewed(p, 'DH-1') };
  const PO = 'claude:po', lines = [], preps = [];
  // The pump's facts are fakes; the lane commands are the real ones on the fixture, and the check stops the cycle.
  const io = {
    project: p.project,
    runs: () => [], recorded: () => new Map(), refining: () => [], propose: () => ({ ids: [], free: 0 }), launches: () => ({ tasks: [], unnamed: [] }),
    brief: () => ({ claims: [], next: [], delegations: [], settings: { pumpConfirm: { value: false, source: 'default' } }, decisions: [] }),
    claim() { throw new Error('nothing is claimed here'); }, start() { throw new Error('nothing starts here'); },
    roles: () => ({ coordinator: PO, po: PO, version: 'a'.repeat(64), material: 0 }),
    status: (id) => ({ stage: 'VERIFY', condition: null, reviewedHead: heads[id], gates: [], open: { task: [], code: [], owed: [] }, fastLane: null }),
    splitDrafts: () => null, ready() { throw new Error('nothing is approved here'); },
    verifying: () => [{ id: 'DH-1', condition: null }],
    lane(sub, tasks = []) {
      if (sub === 'status') return laneStatus(p.project);
      if (sub === 'prep') { preps.push(tasks.join(' ')); return lanePrep(p.project, tasks); }
      if (sub === 'drop') return laneDrop(p.project);
      throw new Error(`stop: no lane ${sub} here`);
    },
  };
  const memo = { said: new Set(), tried: new Set() };
  const cycle = async () => { const r = await pumpCycle({ actor: PO, builds: 0, grooms: 0, land: true, io, memo, now: Date.parse('2026-12-11T12:00:00Z'), say: (l) => lines.push(l) }); await r.landing; };
  const waits = () => lines.filter((l) => l.startsWith('NEEDS COORDINATOR: ') && l.includes('archon 0.18.0') && l.includes(`hb tools --ref ${heads['DH-1']}`));

  await cycle();
  assert.equal(waits().length, 1, lines.join('\n'));
  assert.equal(laneStatus(p.project).lane, null, lines.join('\n'));
  // While the version is missing the task stays held and no lane is prepared for it.
  await cycle();
  assert.deepEqual([preps, waits().length, laneStatus(p.project).lane], [['DH-1'], 1, null]);
  install('0.18.0');
  providers.forEach(receipt);
  await cycle();
  assert.deepEqual(preps, ['DH-1', 'DH-1']);
  assert.deepEqual(laneStatus(p.project).steps?.map((s) => s.task), ['DH-1'], lines.join('\n'));
});

test('a stored Archon registers each missing provider once in its own home', async () => {
  const p = project(UPGRADE);
  const ref = reviewed(p, 'DH-1');
  install('0.18.0');
  const seen = [];
  const exec = (bin, args, { env }) => {
    assert.equal(bin, path.join(process.env.HB_HOME, '.hornbook/tools/archon/0.18.0/archon'));
    assert.equal(env.ARCHON_HOME, path.join(process.env.ARCHON_HOME, 'hornbook-engines/0.18.0'));
    assert.deepEqual(args.slice(0, 2), ['provider', 'add']);
    seen.push(args[2]);
    receipt(args[2]);
  };
  await tools.installRefTools(p.project, ref, { release: RELEASE, exec });
  assert.deepEqual(seen, providers);
  await tools.installRefTools(p.project, ref, { release: RELEASE, exec });
  assert.deepEqual(seen, providers);
});

test("hb tools --ref installs a ref's pinned tools", async () => {
  store();
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'ref-tools-'));
  git(dir, 'init', '-q', '-b', 'main');
  for (const [k, v] of [['user.name', 't'], ['user.email', 't@example.com'], ['commit.gpgsign', 'false']]) git(dir, 'config', k, v);
  fs.writeFileSync(path.join(dir, 'hornbook.lock.json'), lock('0.18.0'));
  git(dir, 'add', '-A');
  git(dir, 'commit', '-qm', 'pin archon 0.18.0');
  const ref = git(dir, 'rev-parse', 'HEAD');
  fs.writeFileSync(path.join(dir, 'hornbook.lock.json'), lock('0.17.2'));
  fs.mkdirSync(path.join(dir, '.hornbook'));
  const active = path.join(dir, '.hornbook/active.json');
  fs.writeFileSync(active, JSON.stringify({ release: 'test' }));
  const before = fs.readFileSync(active);
  const registered = [], fetched = [], announced = [], realFetch = globalThis.fetch;
  globalThis.fetch = async (url) => { fetched.push(String(url)); return { ok: true, status: 200, arrayBuffer: async () => BYTES.buffer.slice(BYTES.byteOffset, BYTES.byteOffset + BYTES.length) }; };
  try {
    // installRefTools is the hb tools --ref command's work; before DH-1901 there is none, and the store stays empty.
    await tools.installRefTools(dir, ref, { release: RELEASE, exec: (_bin, args) => registered.push(args.join(' ')), announce: (l) => announced.push(l), size: async () => BYTES.length });
  } finally { globalThis.fetch = realFetch; }
  const bin = path.join(process.env.HB_HOME, '.hornbook/tools/archon/0.18.0/archon');
  assert.equal(fs.existsSync(bin), true, `the store lacks ${bin}`);
  assert.deepEqual(registered, providers.map((id) => `provider add ${id}`));
  assert.deepEqual(fetched, ['https://github.com/x/archon/releases/download/v0.18.0/archon']);
  assert.match(announced.join('\n'), /fetching archon 0\.18\.0/);
  // DH-2239: hb tools --ref registers through the same announce as its downloads.
  assert.match(announced.join('\n'), /hb: registering providers claude, codex, pi with Archon 0\.18\.0 in .*\n(.*\n)*hb: registered provider pi \(3 of 3\)/);
  assert.equal(fs.existsSync(path.join(process.env.HB_HOME, '.hornbook/tools/archon/0.17.2')), false);
  assert.deepEqual(fs.readFileSync(active), before);

  process.env.ARCHON_HOME = path.join(process.env.HB_HOME, 'active-home');
  const same = { ...RELEASE, tools: { archon: { ...RELEASE.tools.archon, version: '0.18.0' } } };
  await tools.installRefTools(dir, ref, { release: same, exec: () => assert.fail('active providers changed') });
  assert.equal(fs.existsSync(process.env.ARCHON_HOME), false);
});
