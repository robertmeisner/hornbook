// The launcher of a fixture project for `hb run`: a release declaring hornbook-groom and hornbook-adjudicate, and a
// stand-in Archon that only logs its calls. Moved from DH-2245's test/run-no-work-json.test.mjs (DH-2246); shared by it
// and test/pump-start-result.test.mjs. No provider or network.
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { builderIdentity } from '../src/build.mjs';
import { importHost } from '../src/host.mjs';
import { installWorkflows, ledgerFiles, releaseContent, writeLock, writeWorkflows } from './release-fixture.mjs';
import { git } from './backlog-helpers.mjs';
import { placeStandIn, standInBytes } from './stand-in-binary.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
export const COORD = 'claude:coord';
let asset;

// The release declares the two workflows; the stand-in Archon logs every call and answers empty project and run lists.
export function launcher({ project: p, root }) {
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
  git(p, 'push', '-q', 'origin', 'HEAD');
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

