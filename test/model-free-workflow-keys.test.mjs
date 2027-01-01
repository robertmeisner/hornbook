// DH-2399 (issue #305): a workflow with no AI step asks for no model key, at preflight or at launch, while a workflow with
// an AI step keeps asking for every key the release needs. Dummy keys and a stand-in Archon only: no account or model call.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { runWorkflow } from '../src/run-start.mjs';
import { preflightReport } from '../src/run-preflight-report.mjs';
import { builderIdentity } from '../src/build.mjs';
import { toolPath } from '../src/tools.mjs';
import { git, writeFile, writeJson } from '../src/util.mjs';
import { placeStandIn } from './stand-in-binary.mjs';
import { saveSetup, sealRelease } from './release-fixture.mjs';

const KEY = 'ANTHROPIC_API_KEY';
// Every case sets what it needs, so a key in the calling shell changes no result.
delete process.env[KEY];
process.env.HB_HOME = fs.mkdtempSync(path.join(TEST_TMP, 'home-'));

const platform = `${process.platform}-${process.arch}`;
const archonTool = { version: 'test', bin: { [platform]: path.basename(process.execPath) }, assets: { [platform]: { name: 'unused', sha256: 'x' } } };
const SHELL = 'staging-release';
const AI = 'reviewed-release';
const noAuth = () => ({ claude: true, codex: true });

// An installed release whose model set (work-claude) needs ANTHROPIC_API_KEY, as in issue #305, with one workflow of only
// shell steps and one that maps one Claude step.
let projects = 0;
function project() {
  const root = path.join(TEST_TMP, `project-${++projects}`);
  const p = path.join(root, 'p');
  const id = 'dev-harness-1.0.0';
  const models = { [AI]: { review: { provider: 'claude', model: 'opus', effort: 'high' } } };
  writeJson(path.join(p, `.harness/releases/${id}/release.json`), { id, agents: ['claude'], skills: {}, components: {}, plugins: [], tools: { archon: archonTool }, archon: { provider: 'claude', models, modelSource: 'set:work-claude' } });
  sealRelease(path.join(p, `.harness/releases/${id}`));
  writeJson(path.join(p, '.harness/active.json'), { release: id, builder: builderIdentity() });
  writeJson(path.join(p, '.harness/ledger.json'), { files: {}, preexisting: {}, reused: {} });
  writeFile(path.join(p, `.archon/workflows/hornbook/${SHELL}/${SHELL}.yaml`), `name: ${SHELL}\nnodes:\n  - id: build\n    bash: echo staged\n`);
  writeFile(path.join(p, `.archon/workflows/hornbook/${AI}/${AI}.yaml`), `name: ${AI}\nnodes:\n  - id: review\n    provider: claude\n    model: "opus"\n    prompt: go\n`);
  git(p, 'init', '-q');
  saveSetup(p);
  // One copy of the node binary stands in for Archon in every project of this file.
  const tool = toolPath('archon', archonTool);
  if (!fs.existsSync(tool)) {
    fs.mkdirSync(path.dirname(tool), { recursive: true });
    placeStandIn(tool);
  }
  return { root, p };
}

// The stand-in Archon (the linked node binary runs this first) records each subcommand it is asked for.
const shim = (root) => `const fs = require('fs'), path = require('path');
const [cmd, sub] = [path.basename(process.argv[1] ?? ''), process.argv[2]];
fs.appendFileSync(path.join(${JSON.stringify(root)}, 'calls.jsonl'), JSON.stringify([cmd, sub]) + '\\n');
if (cmd === 'workflow' && sub === 'runs') process.stdout.write('{"runs":[]}');
if (cmd === 'project') process.stdout.write('{"projects":[]}');
process.exit(0);
`;

async function launch(workflow) {
  const { root, p } = project();
  writeFile(path.join(root, 'shim.cjs'), shim(root));
  const previous = process.env.NODE_OPTIONS;
  process.env.NODE_OPTIONS = `--require="${path.join(root, 'shim.cjs').replaceAll('\\', '/')}"`;
  let error = null;
  try {
    await runWorkflow(p, workflow, 'x', {}).catch((e) => { error = e; });
  } finally {
    if (previous === undefined) delete process.env.NODE_OPTIONS; else process.env.NODE_OPTIONS = previous;
  }
  const calls = path.join(root, 'calls.jsonl');
  return { error, calls: fs.existsSync(calls) ? fs.readFileSync(calls, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : [] };
}

test('model-free preflight: a workflow with only shell steps reports no missing model key', () => {
  const { p } = project();
  const report = preflightReport(p, SHELL, { env: {}, auth: noAuth });
  assert.ok(report.lines.includes('steps: none; this workflow has no AI step that needs a sign-in or key'), report.lines.join('\n'));
  assert.equal(report.lines.some((l) => l.includes(KEY)), false, report.lines.join('\n'));
  assert.equal(report.ok, true, report.lines.join('\n'));
});

test('model-free launch: a workflow with only shell steps reaches Archon without the key', async () => {
  const ran = await launch(SHELL);
  assert.ok(!(ran.error?.message ?? '').includes(`${KEY} is not set`), ran.error?.message);
  assert.ok(ran.calls.some(([cmd, sub]) => cmd === 'workflow' && sub === 'run'), `Archon was asked to run: ${JSON.stringify(ran.calls)} ${ran.error?.message}`);
});

test('with AI step: a workflow that maps a Claude step still asks for the key at preflight and launch', async () => {
  const { p } = project();
  const report = preflightReport(p, AI, { env: {}, auth: noAuth });
  assert.equal(report.ok, false);
  assert.ok(report.lines.some((l) => l.startsWith(`unmet: ${KEY} is missing`)), report.lines.join('\n'));
  const refused = await launch(AI);
  assert.match(refused.error?.message ?? '', new RegExp(`^${KEY} is not set`));
  assert.deepEqual(refused.calls, [], 'Archon was not asked for anything');
});
