import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { buildRelease } from '../src/build.mjs';
import { withLongPaths } from '../src/git-longpaths.mjs';
import { hostCheckEnv } from '../src/host-check-env.mjs';
import { landingExecution, keptPass } from '../src/integrate.mjs';
import { lanePrep } from '../src/lane.mjs';
import { loadManifest } from '../src/manifest.mjs';
import { forgetWhole } from '../src/release-whole.mjs';
import { fixture, hb, ROOT, useArchon } from './integrate-helpers.mjs';
import { TEST_TMP } from './temp-root.mjs';

const file = 'archon/hornbook/.shared/host-check-omit-env.json';
const write = (file, value) => fs.writeFileSync(file, JSON.stringify(value));
const project = () => fs.mkdtempSync(path.join(TEST_TMP, 'hb-omit-'));
const checks = { offline: 'true', other: 'true' };
const policy = { offline: ['DEMO_SERVICE'] };
const tiers = { quick: { fast: 'true' }, afterFix: { changed: 'true' }, full: { offline: 'true' },
  reportOnly: { directory: 'reports', checks: { read: 'true' } }, singleTest: ['node', '{test}'] };

test('release policy replaces the inherited map and uses the effective tiers', async () => {
  const dir = project(), manifest = path.join(dir, 'hornbook.json');
  const component = (kind, include) => ({ kind, source: { type: 'local', path: path.join(ROOT, 'components', kind) }, include });
  write(path.join(dir, 'base.json'), { name: 'p', version: '1.0.0', checks, hostCheckOmitEnv: { other: ['OLD'] },
    agents: ['codex'], archon: { provider: 'codex', model: 'm', effort: 'low', workflowSkills: [] },
    components: { policy: component('policy'), workflows: component('workflows', ['.shared', 'hornbook-selftest']) } });
  const base = { extends: './base.json' };
  write(manifest, base);
  assert.deepEqual(loadManifest(dir).hostCheckOmitEnv, { other: ['OLD'] });
  write(manifest, { ...base, hostCheckOmitEnv: {} });
  assert.deepEqual(loadManifest(dir).hostCheckOmitEnv, {});
  const selected = { ...policy, fast: ['A', '_B2'], changed: ['C'], read: ['D'] };
  write(manifest, { ...base, checkTiers: tiers, hostCheckOmitEnv: selected });
  const built = await buildRelease(dir, { outDir: path.join(dir, 'out') });
  const output = path.join(built.dir, file);
  assert.deepEqual(fs.existsSync(output) && JSON.parse(fs.readFileSync(output)), selected);
  const controls = withLongPaths({ GIT_LFS_SKIP_SMUDGE: '1', Path: 'tools', HB_TEST_RESULTS: 'results' }, 'win32');
  const parent = Object.freeze({ ...controls, DEMO_SERVICE: '', Demo_Service: 'on' });
  assert.deepEqual(hostCheckEnv(parent, selected, 'offline', 'win32'), controls);
  assert.deepEqual(hostCheckEnv(parent, selected, 'offline', 'linux'), { ...controls, Demo_Service: 'on' });
  assert.deepEqual(hostCheckEnv(parent, selected, 'constructor'), parent);
});

test('invalid policy identifies the position and reason without echoing input', () => {
  const dir = project();
  const invalid = (hostCheckOmitEnv, reason, extra) => {
    write(path.join(dir, 'hornbook.json'), { name: 'p', version: '1.0.0', extends: 'hb:default', checks, hostCheckOmitEnv, ...extra });
    assert.throws(() => loadManifest(dir), ({ message }) => {
      assert.match(message, /^hornbook.json: hostCheckOmitEnv/);
      assert.match(message, reason);
      assert.doesNotMatch(message, /payload|other|Offline|constructor|path|git_|hb_/i);
      return true;
    });
  };
  for (const bad of [null, [], 'payload']) invalid(bad, /map/);
  for (const key of ['Offline', 'constructor', 'payload']) invalid({ [key]: ['A'] }, /\[0\].*unknown check/);
  invalid({ other: ['A'] }, /\[0\].*unknown check/, { checkTiers: tiers });
  for (const bad of [[], 'payload', null]) invalid({ offline: bad }, /\[0\].*nonempty/);
  for (const bad of [null, 1, {}, '', '2payload', 'payload=X', 'payload\n', 'A-B']) {
    invalid({ offline: ['A', bad] }, /\[0\]\[1\].*variable name/);
  }
  for (const key of ['hB_payload', 'Path', 'PathExt', 'SystemRoot', 'ComSpec', 'windir', 'git_lfs_skip_smudge', 'GIT_CONFIG_COUNT', 'GIT_CONFIG_KEY_1', 'Git_Config_Value_0']) {
    invalid({ offline: [key] }, /\[0\]\[0\].*protected/);
  }
});

test('offline landing omits only the selected check’s inherited key and retains names alone', t => {
  const client = 'node -e "console.log(Object.hasOwn(process.env, \'DEMO_SERVICE\'))"';
  const hostCheck = { offline: client, other: client };
  const p = fixture({ hostCheck, hostCheckOmitEnv: policy });
  useArchon(p);
  const prep = lanePrep(p.project, ['DH-1']);
  assert.ok(prep.ok, prep.lines.join('\n'));
  const dummy = 'distinctive-dummy-opt-in';
  const { status, stdout, stderr } = hb(p, ['lane', 'check', '--json'], { HB_HEAVY_CHECKS: '0', DEMO_SERVICE: dummy });
  assert.ok(!(stdout + stderr).includes(dummy));
  assert.equal(status, 0, stdout + stderr);
  const { checks: records, head } = JSON.parse(stdout);
  const probes = records.map(record => {
    const log = path.join(p.project, record.output);
    const bytes = fs.readFileSync(log, 'utf8'), saved = fs.readFileSync(log.replace(/\.log$/, '.json'), 'utf8');
    assert.ok(!(bytes + saved).includes(dummy));
    assert.deepEqual(JSON.parse(saved), record);
    return [record.name, bytes.trim()];
  });
  t.diagnostic(JSON.stringify({ probes, policy: records[0].execution.hostCheckOmitEnv, dummyFound: false }));
  assert.deepEqual(probes, [['offline', 'false'], ['other', 'true']]);
  assert.deepEqual(records[0].execution.hostCheckOmitEnv, policy);
  const release = 'test', run = path.basename(path.dirname(records[0].output));
  const kept = () => keptPass(p.project, run, records, { checks: hostCheck, candidate: head, release, execution: landingExecution(p.project, release) });
  assert.ok(kept());
  const installed = path.join(p.project, '.harness/releases/test', file);
  write(installed, { offline: ['OTHER'] });
  assert.equal(kept(), false);
  write(installed, { offline: ['hB_payload'] });
  assert.throws(kept, /hostCheckOmitEnv.*protected/);
  fs.writeFileSync(installed, 'payload');
  assert.throws(kept, /^Error: (?!.*payload).*hostCheckOmitEnv/);
  // DH-3189: a folder that lost the list hides nothing, so the check must not start on it.
  fs.rmSync(installed);
  const half = hb(p, ['lane', 'check', '--json'], { HB_HEAVY_CHECKS: '0', DEMO_SERVICE: dummy });
  const shown = fs.readdirSync(path.join(p.project, '.harness/integration/host-checks'), { recursive: true }).filter((f) => f.endsWith('.log')).map((f) => fs.readFileSync(path.join(p.project, '.harness/integration/host-checks', f), 'utf8').trim());
  assert.deepEqual(shown.sort(), ['false', 'true'], 'no check ran without the list');
  assert.notEqual(half.status, 0, half.stdout);
  assert.match(half.stderr, /active release test.*not whole/);
  forgetWhole();
  assert.throws(() => landingExecution(p.project, release), /release test .*host-check-omit-env\.json/);
});
