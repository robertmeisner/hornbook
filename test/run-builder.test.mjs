import test from 'node:test';
import assert from 'node:assert/strict';
import { builderIdentity, builderRoot } from '../src/build.mjs';
import { treeHash, walk } from '../src/util.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { readGuidePage } from '../src/guide.mjs';
import { importHost } from '../src/host.mjs';
import { TEST_TMP } from './temp-root.mjs';

test('builder records the complete host fingerprint including executable backlog libraries', () => {
  const files = walk(builderRoot).filter((f) => /^(bin|src|components\/backlog\/lib)\/|^package\.json$/.test(f));
  assert.ok(files.includes('components/backlog/lib/process-tree.mjs'));
  assert.equal(builderIdentity().hostFingerprint, treeHash(builderRoot, files));
});

// A project whose active release this hb built, and the copy of hb its runs, deliveries and landings use.
function retainedHost() {
  const project = fs.mkdtempSync(path.join(TEST_TMP, 'builder-host-'));
  const home = path.join(project, 'home');
  const dir = path.join(project, '.harness/releases/test');
  fs.mkdirSync(dir, { recursive: true });
  const content = treeHash(dir);
  fs.writeFileSync(path.join(dir, 'release.json'), JSON.stringify({ id: 'test', content, lockFingerprint: 'lock', skills: {}, gates: {} }));
  const builder = builderIdentity();
  fs.writeFileSync(path.join(project, '.harness/active.json'), JSON.stringify({ release: 'test', content, lockFingerprint: 'lock', builder }));
  fs.writeFileSync(path.join(project, '.harness/ledger.json'), JSON.stringify({ release: 'test', files: {}, preexisting: {}, reused: {} }));
  const git = (...args) => { const r = spawnSync('git', args, { cwd: project, encoding: 'utf8', windowsHide: true }); assert.equal(r.status, 0, r.stderr); };
  git('init', '-q');
  git('add', '-f', '.harness/active.json', '.harness/ledger.json');
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'release');
  const host = importHost(builderRoot, builder, { HB_HOME: home });
  return { project, home, host };
}

test('retained host entry points recognize the verified release builder', () => {
  const { project, home, host } = retainedHost();
  const cli = (...args) => spawnSync(process.execPath, [path.join(host, 'bin/hb.mjs'), ...args, '--project', project], { encoding: 'utf8', env: { ...process.env, HB_HOME: home, HB_HOST_VERIFIED: '1' }, windowsHide: true });
  for (const args of [['run', 'missing'], ['deliver', 'DH-1', '--as', 'codex:test'], ['lane', 'status']]) {
    const result = cli(...args);
    assert.doesNotMatch(result.stderr, /files git has not committed/);
  }
  fs.chmodSync(path.join(host, 'src/host.mjs'), 0o644);
  fs.appendFileSync(path.join(host, 'src/host.mjs'), '\n// changed\n');
  assert.match(cli('lane', 'status').stderr, /files git has not committed|host fingerprint differs/);
});

test('DH-3173: a workflow step reads the guide from the copy of hb it gets', async () => {
  const { project, home, host } = retainedHost();
  // The copy itself starts the steps, so its own modules make their environment.
  const { runChildEnv } = await import(pathToFileURL(path.join(host, 'src/run-prepare.mjs')).href);
  const { stepEnv } = await import(pathToFileURL(path.join(host, 'src/node-env.mjs')).href);
  const env = stepEnv(runChildEnv({ ...process.env, HB_HOME: home }, 'url'));
  assert.equal(env.HB_CLI, path.join(host, 'bin/hb.mjs'));
  const print = (...args) => {
    const onPath = process.platform !== 'win32' && args[0] === 'models#spend-limits';
    const [command, first] = onPath ? ['hb', []] : [process.execPath, [env.HB_CLI]];
    const run = spawnSync(command, [...first, 'guide', ...args], { cwd: project, encoding: 'utf8', env, windowsHide: true });
    assert.equal(run.status, 0, run.stderr);
    assert.doesNotMatch(run.stderr, /this page describes/, 'the copy is the hb that built the release');
    return run.stdout;
  };
  assert.equal(print('soak'), readGuidePage('soak'), 'a page');
  assert.equal(print('models#spend-limits'), readGuidePage('models#spend-limits'), 'a section, through the hb on the PATH of a step');
  assert.equal(print('guide'), readGuidePage('guide'), 'the index');

  // A copy without the guide says that, not that the page does not exist.
  fs.rmSync(path.join(host, 'docs'), { recursive: true });
  const bare = spawnSync(process.execPath, [env.HB_CLI, 'guide', 'soak'], { cwd: project, encoding: 'utf8', env, windowsHide: true });
  assert.equal(bare.status, 1);
  assert.match(bare.stderr, /came without the user guide; .*git clone .*bin\/hb\.mjs guide soak/);
  assert.doesNotMatch(bare.stderr, /has no page/);
});
