// DH-2245: a launch that starts nothing prints its plain sentence, or under --json one object a program reads by
// `status` alone (docs/guide/run-no-work.md). Runs bin/hb.mjs on fixture ledgers with a stand-in Archon that only
// logs its calls; no provider or network.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { builderIdentity } from '../src/build.mjs';
import { importHost } from '../src/host.mjs';
import { installWorkflows, ledgerFiles, releaseContent, writeLock, writeWorkflows } from './release-fixture.mjs';
import { fixtures, git } from './backlog-helpers.mjs';
import { placeStandIn, standInBytes } from './stand-in-binary.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const COORD = 'claude:coord';
const GROOM = 'DH-1 no longer waits for a groom: it is READY; nothing launched';
const ADJUDICATE = 'DH-1 has no open material task findings; nothing to adjudicate';
const KEYS = ['message', 'problems', 'recorded', 'status', 'verdict'];
let asset;

// The release declares the two workflows; the stand-in Archon logs every call and answers empty project and run lists.
function launcher({ project: p, root }) {
  const home = path.join(root, 'home');
  const plat = `${process.platform}-${process.arch}`;
  placeStandIn(path.join(home, '.dev-harness/tools/archon/test', path.basename(process.execPath)));
  const relDir = path.join(p, '.harness/releases/test');
  fs.mkdirSync(relDir, { recursive: true });
  const gates = { 'hornbook-groom': ['provenance', 'final-gate'], 'hornbook-adjudicate': ['provenance', 'final-gate'] };
  writeWorkflows(relDir, gates);
  asset ??= { name: path.basename(process.execPath), sha256: createHash('sha256').update(standInBytes()).digest('hex') };
  const tools = { archon: { version: 'test', bin: { [plat]: path.basename(process.execPath) }, assets: { [plat]: asset } } };
  const lockFingerprint = writeLock(relDir, tools);
  const content = releaseContent(relDir);
  const builder = builderIdentity();
  fs.writeFileSync(path.join(p, '.harness/active.json'), JSON.stringify({ release: 'test', content, lockFingerprint, builder }));
  fs.writeFileSync(path.join(p, '.harness/ledger.json'), JSON.stringify({ release: 'test', files: ledgerFiles(relDir), preexisting: {}, reused: {} }));
  fs.writeFileSync(path.join(relDir, 'release.json'), JSON.stringify({ id: 'test', content, lockFingerprint, skills: {}, gates, tools }));
  installWorkflows(p, relDir);
  git(p, 'add', '-f', '.harness/active.json', '.harness/ledger.json', ...Object.keys(ledgerFiles(relDir)));
  git(p, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'release fixture');
  importHost(ROOT, builder, { HB_HOME: home });
  const shim = path.join(root, 'archon-shim.cjs');
  const calls = path.join(root, 'archon-argv.jsonl');
  fs.writeFileSync(calls, '');
  fs.writeFileSync(shim, `if (/[\\\\/]tools[\\\\/]archon[\\\\/]/.test(process.execPath)) { require('fs').appendFileSync(${JSON.stringify(calls)}, JSON.stringify(process.argv.slice(2)) + '\\n'); process.stdout.write('{"projects":[],"runs":[],"total":0}'); process.exit(0); }`);
  const run = (env, ...args) => spawnSync(process.execPath, [path.join(ROOT, 'bin/hb.mjs'), 'run', ...args, '--as', COORD, '--project', p],
    { encoding: 'utf8', env: { ...process.env, HB_HOME: home, HB_ACTOR: '', HB_PUMP_GROOM: '', ...env, NODE_OPTIONS: `--require="${shim.replaceAll('\\', '/')}"` }, windowsHide: true });
  const started = () => fs.readFileSync(calls, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((a) => a[0] === 'run');
  return { run, started, runs: () => fs.existsSync(path.join(p, '.harness/runs.jsonl')) };
}

const cases = [
  ['a pump-marked groom of a READY task', () => fixtures.ready(), { HB_PUMP_GROOM: '1' }, ['hornbook-groom', '--task', 'DH-1'], GROOM],
  ['an adjudication of a task with no open findings', () => fixtures.tasks(1), {}, ['hornbook-adjudicate', '--task', 'DH-1'], ADJUDICATE],
];

for (const [name, fixture, env, args, sentence] of cases) {
  test(`${name} prints its sentence, or one no-work object under --json, and starts no Archon`, () => {
    const l = launcher(fixture());
    const plain = l.run(env, ...args);
    assert.equal(plain.status, 0, plain.stderr);
    assert.equal(plain.stdout, `${sentence}\n`, 'only the sentence');

    const json = l.run(env, ...args, '--json');
    assert.equal(json.status, 0, json.stderr);
    const out = JSON.parse(json.stdout);
    assert.deepEqual(Object.keys(out).sort(), KEYS);
    assert.equal(out.status, 'no-work');
    assert.equal(out.verdict, 'no-work');
    assert.deepEqual(out.problems, []);
    assert.equal(out.recorded, null);
    assert.equal(out.message, sentence);
    assert.deepEqual(l.started(), [], 'Archon is never started');
    assert.equal(l.runs(), false, 'no run is recorded');
  });
}
