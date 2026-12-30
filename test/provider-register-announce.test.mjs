import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { removeFolder } from './remove-folder.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { installTools } from '../src/archon.mjs';
import { engineHome, PROVIDER_RECEIPTS } from '../src/archon-home.mjs';
import { toolPath } from '../src/tools.mjs';
import { writeJson } from '../src/util.mjs';
import { placeStandIn } from './stand-in-binary.mjs';

// DH-2239: provider registration on a first install takes minutes, so hb says what it registers and when each is done.
const platform = `${process.platform}-${process.arch}`;
const archonTool = { version: 'test', bin: { [platform]: path.basename(process.execPath) }, assets: { [platform]: { name: 'unused', sha256: 'x' } } };
const PROVIDERS = ['claude', 'codex', 'pi'];

// A project with one active release on providers claude, codex and pi, and the stand-in Archon binary under a temporary HB_HOME.
function setup() {
  const root = fs.mkdtempSync(path.join(TEST_TMP, 'provider-announce-'));
  process.env.HB_HOME = path.join(root, 'home');
  process.env.ARCHON_HOME = path.join(root, 'archon-home');
  const p = path.join(root, 'p');
  writeJson(path.join(p, '.harness/active.json'), { release: 'test' });
  writeJson(path.join(p, '.harness/releases/test/release.json'), { id: 'test', tools: { archon: archonTool }, archon: { provider: 'claude', providers: PROVIDERS } });
  const tool = toolPath('archon', archonTool);
  fs.mkdirSync(path.dirname(tool), { recursive: true });
  placeStandIn(tool);
  return { root, p };
}

// Calls and announced lines in one ordered log, so a line's place relative to each provider add is visible.
function recorder(failOn) {
  const log = [];
  const exec = (_bin, args) => {
    if (args[2] === failOn) throw new Error(`provider add ${failOn} failed`);
    log.push(`exec: ${args.join(' ')}`);
  };
  return { log, exec, announce: (line) => log.push(line) };
}

test('a first registration announces the providers, the engine home and the wait, then each provider as it is registered', async (t) => {
  const { root, p } = setup();
  t.after(() => removeFolder(root));
  const { log, exec, announce } = recorder();
  await installTools(p, { exec, announce });
  assert.deepEqual(log, [
    `hb: registering providers claude, codex, pi with Archon test in ${engineHome('test')}; each is a download about as large as Archon itself, and the next line can take several minutes. If this is cut off, run the same command again`,
    'exec: provider add claude',
    'hb: registered provider claude (1 of 3)',
    'exec: provider add codex',
    'hb: registered provider codex (2 of 3)',
    'exec: provider add pi',
    'hb: registered provider pi (3 of 3)',
  ]);
});

test('a provider whose registration fails gets no registered line and the error still rejects', async (t) => {
  const { root, p } = setup();
  t.after(() => removeFolder(root));
  const { log, exec, announce } = recorder('codex');
  await assert.rejects(installTools(p, { exec, announce }), /provider add codex failed/);
  assert.deepEqual(log.slice(1), ['exec: provider add claude', 'hb: registered provider claude (1 of 3)']);
});

test('a machine with every provider registered prints no registration line', async (t) => {
  const { root, p } = setup();
  t.after(() => removeFolder(root));
  for (const provider of PROVIDERS) {
    const dir = path.join(engineHome('test'), ...PROVIDER_RECEIPTS, `provider-${provider}`);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `archon-provider-${provider}`), 'provider');
    writeJson(path.join(dir, 'receipt.json'), { descriptor: { id: provider, protocol: 3 }, tag: 'vtest', manifest: { name: `provider-${provider}`, kind: 'provider', executable: `archon-provider-${provider}` } });
  }
  const { log, exec, announce } = recorder();
  await installTools(p, { exec, announce });
  assert.deepEqual(log, []);
});
