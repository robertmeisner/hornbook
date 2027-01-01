import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { isolatedEnv } from './run-suite.mjs';
import { placeStandIn } from './stand-in-binary.mjs';
import { toolPath } from '../src/tools.mjs';
import { writeFile, writeJson } from '../src/util.mjs';
import { doctorPiCatalog } from '../src/doctor.mjs';
import { prepareRun } from '../src/run-prepare.mjs';
import { preflightReport } from '../src/run-preflight-report.mjs';
import { sealRelease } from './release-fixture.mjs';

// Simulate direct node --test startup before installing the fixture override.
process.env.PI_CODING_AGENT_DIR = 'synthetic-only';
const { TEST_TMP } = await import('./temp-root.mjs');
const inherited = process.env.PI_CODING_AGENT_DIR;

test('direct test setup drops an inherited Pi agent directory', () => {
  assert.equal(inherited, undefined);
});

test('the suite drops an inherited Pi agent directory', () => {
  const env = isolatedEnv({ PI_CODING_AGENT_DIR: 'outside' }, path.join(TEST_TMP, 'suite'));
  assert.equal(env.PI_CODING_AGENT_DIR, undefined);
});

const project = path.join(TEST_TMP, 'project');
const agent = path.join(TEST_TMP, 'private-agent');
const file = path.join(agent, 'models.json');
const pick = model => ({ provider: 'pi', model });
const demo = { plan: pick('openai/gpt-6.3-astra'), review: pick('local/org/model'), repeat: pick('openai/gpt-6.3-astra') };
const models = { demo, other: { plan: pick('local/unrelated') } };
const platform = `${process.platform}-${process.arch}`;
const archon = { version: 'test', bin: { [platform]: path.basename(process.execPath) }, assets: { [platform]: { name: 'unused', sha256: 'x' } } };
const release = { id: 'test', gates: { demo: ['final-gate'] }, sessions: { demo: {} }, tools: { archon }, archon: { provider: 'pi', models } };
writeJson(path.join(project, '.harness/releases/test/release.json'), release);
sealRelease(path.join(project, '.harness/releases/test'));
writeJson(path.join(project, '.harness/active.json'), { release: 'test' });
writeJson(path.join(project, '.harness/ledger.json'), { files: {}, preexisting: {}, reused: {} });
const nodes = Object.entries(demo).map(([id, p]) => `  - id: ${id}\n    provider: pi\n    model: ${p.model}\n    prompt: go\n`).join('');
writeFile(path.join(project, '.archon/workflows/hornbook/demo/demo.yaml'), `name: demo\nnodes:\n${nodes}  - id: final-gate\n    bash: echo ok\n`);
process.env.PI_CODING_AGENT_DIR = agent;
placeStandIn(toolPath('archon', archon));
const shim = path.join(TEST_TMP, 'archon.cjs');
writeFile(shim, `const sub = process.argv[2]; process.stdout.write(sub === 'runs' ? '{"runs":[],"total":0}' : sub === 'status' ? '{"runs":[]}' : require('path').basename(process.argv[1] ?? '') === 'project' ? '{"projects":[]}' : '{}'); process.exit(0);`);
process.env.NODE_OPTIONS = `--require="${shim.replaceAll('\\', '/')}"`;
const catalog = (cost, local) => writeJson(file, { providers: {
  openai: { models: [{ id: 'gpt-6.3-astra', cost }] }, local: { models: [local] },
} });
function reports() {
  const options = { noWorktree: true };
  const pre = preflightReport(project, 'demo', options);
  assert.equal(pre.ok, true, pre.lines.join('\n'));
  const launch = prepareRun(project, 'demo', '', options);
  return [pre.lines, launch.warnings].map(lines => lines.filter(l => l.includes('Pi catalog')).join('\n'));
}

test('priced: doctor confirms each distinct pick across conventional steps and profile variants', () => {
  const cost = { input: 8, output: 40, cacheRead: 0.4, cacheWrite: 10 };
  catalog(cost, { id: 'org/model', cost });
  const profile = { id: 'optional', models: { demo: { review: demo.review, repeat: demo.plan } } };
  const { confirmed, warnings } = doctorPiCatalog({
    archon: { models: { demo: { plan: demo.plan, repeat: demo.repeat } } },
    providerProfiles: { runtime: 'profile-selection', profiles: [profile] },
  }, process.env);
  assert.deepEqual(warnings, []);
  assert.equal(confirmed.length, 2);
  for (const p of Object.values(demo)) assert.ok(confirmed.some(l => l.includes(p.model) && l.includes('prices confirmed')));
});

test('unpriced: missing and zero rates warn without blocking', () => {
  catalog({ input: 8, output: 0 }, { id: 'org/model' });
  for (const text of [...reports(), doctorPiCatalog(release, process.env).warnings.join('\n')]) {
    for (const p of Object.values(demo)) assert.ok(text.split('\n').some(l => l.includes(p.model) && l.includes('$0 toward run and day limits')), text);
  }
});

test('unknown: match the vendor and full id, not an unrelated workflow', () => {
  catalog({ input: 8, output: 40 }, { id: 'org', cost: { input: 1, output: 2 } });
  for (const text of reports()) {
    assert.match(text, /local\/org\/model.*cannot confirm.*bundled.*models.json.*see hb guide models#what-guards-a-pi-step\./);
    assert.doesNotMatch(text, /unrelated|openai|\$0/);
  }
});

test('bad file: one safe warning and unconfirmed picks', () => {
  writeFile(file, '{private-marker');
  for (const text of [...reports(), doctorPiCatalog(release, process.env).warnings.join('\n')]) {
    assert.equal(text.match(/invalid/g)?.length, 1, text);
    for (const p of Object.values(demo)) assert.ok(text.includes(p.model));
    assert.doesNotMatch(text, /private-marker|private-agent|SyntaxError|\$0/);
  }
});
