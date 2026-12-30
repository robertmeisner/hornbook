// DH-778: a run's steps get the release's pinned RTK as `hb-rtk`, beside `hb`, on the PATH hb hands them. Offline: a stub
// binary stands in for the pinned file, and a bash login shell whose profile puts another rtk first proves the name is found.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { removeFolder } from './remove-folder.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { prepareRun } from '../src/run-prepare.mjs';
import { builderIdentity } from '../src/build.mjs';
import { importHost } from '../src/host.mjs';
import { toolPath } from '../src/tools.mjs';
import { releaseContent, writeLock, writeWorkflows } from './release-fixture.mjs';
import { standInSource } from './archon-stand-in.mjs';
import { makeReady, setup } from './backlog-helpers.mjs';
import { placeStandIn } from './stand-in-binary.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const root = fs.mkdtempSync(path.join(TEST_TMP, 'step-rtk-'));
after(() => removeFolder(root));
const home = path.join(root, 'home');
const STATE = path.join(root, 'state');
const bin = path.join(home, '.dev-harness/tools/archon/test', path.basename(process.execPath));
const plat = `${process.platform}-${process.arch}`;
const WORKFLOW = 'hornbook-selftest';

const { project: p } = setup(1);
makeReady(p, 'DH-1');
fs.mkdirSync(path.dirname(bin), { recursive: true });
placeStandIn(bin);
const relDir = path.join(p, '.harness/releases/test');
fs.mkdirSync(relDir, { recursive: true });
const facts = writeWorkflows(relDir, { [WORKFLOW]: ['x'] });
const content = releaseContent(relDir);
const builder = builderIdentity();
importHost(ROOT, builder, { HB_HOME: home });
fs.mkdirSync(STATE);
const shim = path.join(root, 'shim.cjs');
fs.writeFileSync(shim, standInSource({ STATE, PIPE: path.join(root, 'ipc'), UUID: 'abcdef01-2345-4789-abcd-ef0123456789', HELLO_GRANDCHILD: '' }));
fs.writeFileSync(path.join(STATE, 'state.json'), JSON.stringify({ runs: [] }));

const archon = { version: 'test', bin: { [plat]: path.basename(process.execPath) } };
const rtk = { version: '1.1.0', bin: { [plat]: 'rtk' } };
const stub = toolPath('rtk', rtk, { HB_HOME: home });
const install = (version = '1.1.0') => {
  fs.mkdirSync(path.dirname(stub), { recursive: true });
  fs.writeFileSync(stub, `#!/bin/sh\necho "rtk ${version}"\n`, { mode: 0o755 });
};
const uninstall = () => fs.rmSync(stub, { force: true });
const pathKey = (env) => Object.keys(env).find((k) => k.toUpperCase() === 'PATH');

// Prepares a run of the release as given and returns the step PATH's first folder, the warning lines and the env.
function launch({ tools = { archon, rtk }, components } = {}) {
  const lockFingerprint = writeLock(relDir, tools);
  fs.writeFileSync(path.join(relDir, 'release.json'), JSON.stringify({ id: 'test', skills: {}, content, lockFingerprint, gates: facts.gates, sessions: facts.sessions, tools, ...(components && { components }), archon: { provider: 'claude' } }));
  fs.writeFileSync(path.join(p, '.harness/active.json'), JSON.stringify({ release: 'test', content, lockFingerprint, builder }));
  fs.writeFileSync(path.join(p, '.harness/ledger.json'), JSON.stringify({ release: 'test', files: {}, preexisting: {}, reused: {} }));
  const saved = { HB_HOME: process.env.HB_HOME, NODE_OPTIONS: process.env.NODE_OPTIONS, error: console.error };
  const errs = [];
  Object.assign(process.env, { HB_HOME: home, NODE_OPTIONS: `--require="${shim.replaceAll('\\', '/')}"` });
  console.error = (...a) => errs.push(a.join(' '));
  try {
    const { env } = prepareRun(p, WORKFLOW, 'x', { noWorktree: true });
    return { env, dir: env[pathKey(env)].split(path.delimiter)[0], errs: errs.filter((l) => /rtk/.test(l)) };
  } finally {
    console.error = saved.error;
    for (const k of ['HB_HOME', 'NODE_OPTIONS']) if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k];
  }
}
const names = (dir) => fs.readdirSync(dir).filter((n) => !n.endsWith('.tmp')).sort();
const hbOnly = process.platform === 'win32' ? ['hb', 'hb.cmd'] : ['hb'];

const bash = spawnSync('bash', ['--version'], { encoding: 'utf8', windowsHide: true });

test('a pinned, installed RTK is hb-rtk beside hb, found by a login shell whose profile puts another rtk first', { skip: process.platform === 'win32' || bash.status !== 0 ? 'no bash' : false }, (t) => {
  install();
  const { env, dir, errs } = launch();
  assert.ok(names(dir).includes('hb') && names(dir).includes('hb-rtk'), names(dir).join());
  assert.deepEqual(errs, [], 'an installed pin raises no warning');
  assert.equal(launch().dir, dir, 'a second run uses the same folder');
  // The user's rtk (0.48.0) sits first on PATH after the profile ran; hb-rtk still runs the pinned file.
  const other = path.join(root, 'user-bin');
  fs.mkdirSync(other);
  fs.writeFileSync(path.join(other, 'rtk'), '#!/bin/sh\necho "rtk 0.48.0"\n', { mode: 0o755 });
  const login = path.join(root, 'login-home');
  fs.mkdirSync(login);
  fs.writeFileSync(path.join(login, '.bash_profile'), `export PATH='${other}':"$PATH"\n`);
  const shell = (cmd) => spawnSync('bash', ['-lc', cmd], { env: { ...env, HOME: login }, encoding: 'utf8', windowsHide: true });
  // A system profile that resets PATH (Debian's /etc/profile) drops the folder whatever hb does: the instruction then says to run commands as written.
  if (!shell('echo "$PATH"').stdout.split(path.delimiter).includes(dir)) return t.skip('the system profile of this machine resets PATH');
  const r = shell('rtk --version; hb-rtk --version');
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, 'rtk 0.48.0\nrtk 1.1.0\n');
});

test('a pinned RTK that is not installed adds no hb-rtk, even after an earlier run had it, and warns once without refusing the run', () => {
  install();
  const earlier = launch().dir;
  uninstall();
  const { dir, errs } = launch();
  assert.notEqual(dir, earlier, 'the folder that held hb-rtk is not reused');
  assert.deepEqual(names(dir), hbOnly);
  assert.equal(errs.length, 1, errs.join('\n'));
  assert.match(errs[0], /1\.1\.0.*hb tools/);
});

test('a release that pins no RTK, or whose rtk component is disabled, has no hb-rtk and no warning', () => {
  for (const spec of [{ tools: { archon } }, { tools: { archon, rtk }, components: { rtk: { kind: 'tool', enabled: false, version: '1.1.0' } } }]) {
    for (const installed of [true, false]) {
      if (installed) install(); else uninstall();
      const { dir, errs } = launch(spec);
      assert.deepEqual(names(dir), hbOnly, JSON.stringify([spec.components, installed]));
      assert.deepEqual(errs, []);
    }
  }
});
