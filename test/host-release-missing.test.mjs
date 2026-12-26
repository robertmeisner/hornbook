// The run-release refusal names what hb could not find: a release folder without its release.json (and the files it
// holds) or a baseline commit not in this checkout, and hb run --check names the retire command for an ended run.
// hostRelease is called in-process; the one CLI case runs bin/hb.mjs against the Archon stand-in, as run-wait does.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { removeFolder } from './remove-folder.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { publishStandInState, standInSource } from './archon-stand-in.mjs';
import { builderIdentity } from '../src/build.mjs';
import { hostRelease } from '../src/host.mjs';
import { installWorkflows, ledgerFiles, releaseContent, writeLock, writeWorkflows } from './release-fixture.mjs';
import { placeStandIn } from './stand-in-binary.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const RUN = 'dddddddd-4444-4444-8444-444444444444';
const root = fs.mkdtempSync(path.join(TEST_TMP, 'host-release-missing-'));
after(() => removeFolder(root));
const home = path.join(root, 'home');
const p = path.join(root, 'project');
const STATE = path.join(root, 'state');
const plat = `${process.platform}-${process.arch}`;
const git = (...args) => spawnSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', ...args], { cwd: p, encoding: 'utf8', windowsHide: true }).stdout.trim();
placeStandIn(path.join(home, '.dev-harness/tools/archon/0.14.0', path.basename(process.execPath)));
fs.mkdirSync(STATE, { recursive: true });
spawnSync('git', ['init', '-q', '-b', 'main', p], { windowsHide: true });

// The release the checkout has active now, readable and complete, so the run is discovered with its engine.
const rel = path.join(p, '.harness/releases/test');
fs.mkdirSync(rel, { recursive: true });
const gates = { 'hornbook-selftest': ['x'] };
writeWorkflows(rel, gates);
installWorkflows(p, rel);
const tools = { archon: { version: '0.14.0', bin: { [plat]: path.basename(process.execPath) } } };
const lockFingerprint = writeLock(rel, tools);
const content = releaseContent(rel);
const builder = builderIdentity();
fs.writeFileSync(path.join(rel, 'release.json'), JSON.stringify({ id: 'test', content, lockFingerprint, skills: {}, gates, tools }));

// The run's own baseline names an old release whose folder kept its lock and settings but lost release.json.
const OLD = 'old-0.1.7';
const old = path.join(p, '.harness/releases', OLD);
fs.mkdirSync(old, { recursive: true });
fs.writeFileSync(path.join(old, 'harness.lock.json'), '{}');
fs.writeFileSync(path.join(old, 'harness-settings.json'), '{}');
const commit = (release, files, message) => {
  fs.writeFileSync(path.join(p, '.harness/active.json'), JSON.stringify({ release, content, lockFingerprint, builder }));
  fs.writeFileSync(path.join(p, '.harness/ledger.json'), JSON.stringify({ release, files, preexisting: {}, reused: {} }));
  git('add', '-f', '.harness/active.json', '.harness/ledger.json');
  git('commit', '-qm', message);
  return git('rev-parse', 'HEAD');
};
const baseline = commit(OLD, {}, 'old release');
commit('test', ledgerFiles(rel), 'current release');
const provenance = { release: OLD, lockFingerprint, builder, baseline };

test('a release folder without release.json is named with the files it holds, not called missing', () => {
  assert.throws(() => hostRelease(p, { baseline, provenance }), (e) => {
    assert.doesNotMatch(e.message, /is missing/);
    assert.match(e.message, new RegExp(`\\.harness/releases/${OLD} has no release\\.json`));
    assert.match(e.message, /harness\.lock\.json/);
    assert.match(e.message, /harness-settings\.json/);
    assert.match(e.message, /restore the recorded release and its baseline before retrying$/);
    return true;
  });
});

test('a baseline commit absent from the checkout is named by its id', () => {
  const absent = 'deadbeef'.repeat(5);
  assert.throws(() => hostRelease(p, { baseline: absent, provenance: { ...provenance, baseline: absent } }), (e) => {
    assert.doesNotMatch(e.message, /has no active record/);
    assert.match(e.message, new RegExp(`${absent} is not in this checkout`));
    assert.match(e.message, /restore the recorded release and its baseline before retrying$/);
    return true;
  });
});

test('hb run --check on a failed run of such a release names the retire command and records nothing', () => {
  const artifacts = path.join(root, 'artifacts/runs', RUN);
  fs.mkdirSync(artifacts, { recursive: true });
  fs.writeFileSync(path.join(artifacts, 'provenance.json'), JSON.stringify({ run: RUN, workflow: 'hornbook-selftest', ...provenance }));
  publishStandInState(fs, STATE, { runs: [{ id: RUN, workflow_name: 'hornbook-selftest', status: 'failed', metadata: {}, nodes: [],
    working_path: p, transcript_path: path.join(root, 'logs', `${RUN}.jsonl`), checkout_baseline: { commit: baseline } }] });
  const shim = path.join(root, 'shim.cjs');
  fs.writeFileSync(shim, standInSource({ STATE, PIPE: path.join(root, 'ipc'), UUID: RUN, HELLO_GRANDCHILD: '' }));
  const cli = spawnSync(process.execPath, [path.join(ROOT, 'bin/hb.mjs'), 'run', '--check', RUN, '--as', 'claude:check', '--project', p], {
    encoding: 'utf8', windowsHide: true, env: { ...process.env, HB_HOME: home, NODE_OPTIONS: `--require="${shim.replaceAll('\\', '/')}"` } });
  assert.equal(cli.status, 1, cli.stderr + cli.stdout);
  assert.match(cli.stderr, /has no release\.json/);
  assert.match(cli.stderr, new RegExp(`hb run --retire ${RUN} --reason`));
  assert.equal(fs.existsSync(path.join(artifacts, 'run-record.json')), false);
  assert.equal(fs.existsSync(path.join(p, '.harness/runs.jsonl')), false);
});
