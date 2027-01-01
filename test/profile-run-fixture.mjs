import fs from 'node:fs';
import path from 'node:path';
import { TEST_TMP } from './temp-root.mjs';
import { placeStandIn } from './stand-in-binary.mjs';
import { variantFile } from '../src/provider-profiles.mjs';
import { toolPath } from '../src/tools.mjs';
import { hashFile, writeFile, writeJson } from '../src/util.mjs';
import { sealRelease } from './release-fixture.mjs';

const platform = `${process.platform}-${process.arch}`;
const ARCHON = { version: 'test', bin: { [platform]: path.basename(process.execPath) }, assets: { [platform]: { name: 'unused', sha256: 'x' } } };
const SUB_MODEL = { provider: 'claude', model: 'opus', effort: 'high' };
const WORK_MODEL = { provider: 'claude', model: 'sonnet', effort: 'high' };

// A rendered variant whose parsed node bindings are exactly the profile's recorded models.
const variant = (model, workflow = 'demo') => `name: ${workflow}\nnodes:\n  - id: plan\n    provider: ${model.provider}\n    model: ${model.model}\n    prompt: plan\n  - id: final-gate\n    bash: echo ok\n`;

function profile(id, workflow, model, accounts) {
  return {
    id, modelClass: id, accounts, providers: [model.provider], efforts: { [workflow]: { plan: model.effort } },
    models: { [workflow]: { plan: model } }, gates: { [workflow]: ['final-gate'] }, sessions: { [workflow]: {} }, stepCaps: {},
  };
}

// A project with one active release. `runtime` undefined makes it roster-only: the roster is readable but the host
// cannot select a profile at run time.
function project({ runtime = 'profile-selection', capable = true, workflow = 'demo', subId = 'sub',
  root = fs.mkdtempSync(path.join(TEST_TMP, 'profile-run-')), id = 'test' } = {}) {
  const p = path.join(root, 'p');
  const rel = path.join(p, '.harness/releases', id);
  const subFolder = path.join(root, 'claude-sub');
  fs.mkdirSync(subFolder, { recursive: true });
  writeFile(path.join(subFolder, '.credentials.json'), JSON.stringify({ claudeAiOauth: { accessToken: 'synthetic-token-1' } }));
  writeFile(path.join(subFolder, '.claude.json'), JSON.stringify({ numStartups: 1, oauthAccount: { accountUuid: 'uuid-sub-account' } }));
  const sub = profile(subId, workflow, SUB_MODEL, { claude: { claudeConfigDir: subFolder } });
  const work = profile('work', workflow, WORK_MODEL, { claude: { apiKeyEnv: { anthropic: { child: 'ANTHROPIC_API_KEY', source: 'WORK_CLAUDE_KEY' } } } });
  for (const [def, model] of [[sub, SUB_MODEL], [work, WORK_MODEL]]) {
    writeFile(variantFile(rel, def.id, workflow), variant(model, workflow));
    def.variants = { [workflow]: hashFile(variantFile(rel, def.id, workflow)) };
  }
  const roster = { ...(capable ? { runtime } : {}), failover: false, profiles: [sub, work] };
  writeJson(path.join(rel, 'provider-profiles.json'), roster);
  const archon = { provider: 'claude', effort: 'high', models: { [workflow]: { plan: SUB_MODEL } } };
  writeJson(path.join(rel, 'release.json'), { id, gates: { [workflow]: ['final-gate'] }, sessions: { [workflow]: {} }, tools: { archon: ARCHON }, archon, providerProfiles: roster });
  sealRelease(rel);
  writeJson(path.join(p, '.harness/active.json'), { release: id });
  writeJson(path.join(p, '.harness/ledger.json'), { files: {}, preexisting: {}, reused: {} });
  // The conventional installed tree a launch and preflight read for the workflow's shape, plus a model-free workflow.
  for (const [name, text] of [[workflow, variant(SUB_MODEL, workflow)], ['noai', 'name: noai\nnodes:\n  - id: go\n    bash: echo hi\n']]) {
    writeFile(path.join(p, `.archon/workflows/hornbook/${name}/${name}.yaml`), text);
  }
  return { root, p, rel, subFolder, roster, sub, work };
}

// The Archon stand-in: this node binary, placed by placeStandIn, that prints the JSON a launch preparation reads, logging each call.
function standIn(root) {
  const home = path.join(root, 'home');
  process.env.HB_HOME = home;
  process.env.ARCHON_HOME = path.join(root, 'archon-home');
  const tool = toolPath('archon', ARCHON);
  placeStandIn(tool);
  const log = path.join(root, 'archon-calls.jsonl');
  const shim = path.join(root, 'archon-shim.cjs');
  // Node executes its first argument as a script path, so the Archon subcommand lands in process.argv[2].
  writeFile(shim, `const fs = require('fs'); const args = process.argv.slice(1); if (process.env.HB_SHIM_LOG) fs.appendFileSync(process.env.HB_SHIM_LOG, JSON.stringify(args) + '\\n'); const sub = process.argv[2]; const out = sub === 'runs' ? '{"runs":[],"total":0}' : sub === 'status' ? '{"runs":[]}' : require('path').basename(process.argv[1] ?? '') === 'project' ? '{"projects":[]}' : '{}'; process.stdout.write(out); process.exit(0);`);
  process.env.HB_SHIM_LOG = log;
  process.env.NODE_OPTIONS = `--require="${shim.replaceAll('\\', '/')}"`;
  const calls = () => fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line)) : [];
  return { home, tool, log, calls };
}

export { ARCHON, project, standIn, variant, WORK_MODEL };
