// DH-1623: groom steps keep the files they cite as evidence in the run's artifacts folder, and the save steps warn on
// stderr when the step's own output still cites a path in the OS temporary folder; stdout and the saved files stay as they were.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { readJson, writeJson } from '../src/util.mjs';

const repoRoot = path.resolve(import.meta.dirname, '..');
const FIXTURE = path.join(import.meta.dirname, 'fixtures/groom-6ae7aef1');
const GATE = path.join(repoRoot, 'components/workflows/.shared/gate.mjs');
const YAML = path.join(repoRoot, 'components/workflows/hornbook-groom/hornbook-groom.yaml');
const hash32 = (f) => createHash('sha256').update(fs.readFileSync(f)).digest('hex').slice(0, 32);
const warnings = (res) => res.stderr.split('\n').filter((l) => l.startsWith('warning:'));

function gate(cwd, args, node, input = '') {
  const env = { ...process.env, WORKFLOW_ID: 'run1', ARCHON_NODE_EXECUTION: JSON.stringify({ runId: 'run1', path: node }) };
  return spawnSync(process.execPath, [GATE, ...args], { cwd, env, input, encoding: 'utf8', windowsHide: true });
}

// A checkout with the backlog format the gate loads, and an artifacts folder with round 1's proposal saved.
function groomDir(cwd, art) {
  fs.mkdirSync(path.join(cwd, '.harness/bin/lib'), { recursive: true });
  fs.copyFileSync(path.join(repoRoot, 'components/backlog/lib/format.mjs'), path.join(cwd, '.harness/bin/lib/format.mjs'));
  fs.mkdirSync(art, { recursive: true });
  fs.copyFileSync(path.join(FIXTURE, 'proposal.md'), path.join(art, 'proposal.md'));
  writeJson(path.join(art, 'task.json'), { ...readJson(path.join(FIXTURE, 'task.json')), size: { budget: 20000 } });
  const res = gate(cwd, ['proposal', art, '1'], 'check-proposal-r1');
  assert.equal(res.status, 0, res.stderr);
  return { cwd, art };
}

// The gate folders of these cases lie beside os.tmpdir() (iso-tmp in the suite), not inside it.
const besideTmp = () => {
  const cwd = fs.mkdtempSync(path.join(TEST_TMP, 'hb-temp-evidence-'));
  return groomDir(cwd, path.join(cwd, 'art'));
};

const saveGrill = (dir, node, out) => gate(dir.cwd, ['save-grill', dir.art, node, '1'], 'save-grills-r1', JSON.stringify(out));
const saveSynthesis = (dir, out) => gate(dir.cwd, ['save-synthesis', dir.art, '1'], 'save-synthesis-r1', JSON.stringify(out));

test('groom prompts name step-evidence', () => {
  const yaml = fs.readFileSync(YAML, 'utf8');
  const prompt = (id, next) => yaml.slice(yaml.indexOf(`- id: ${id}\n`), yaml.indexOf(`- id: ${next}\n`));
  for (const [id, next] of [['draft', 'check-proposal'], ['grill-structure', 'grill-risk'], ['grill-risk', 'save-grills']]) {
    assert.ok(prompt(id, next).includes('$ARTIFACTS_DIR/step-evidence/'), `${id} prompt names $ARTIFACTS_DIR/step-evidence/`);
  }
});

test('save-grill warns on temp citations', () => {
  const dir = besideTmp();
  const cited = path.join(os.tmpdir(), 'hb-DH-1-grill-risk-r1-x', 'result.json');
  // A sibling whose name only starts with the temporary folder's name is not in it.
  const sibling = `${os.tmpdir()}x/result.json`;
  const out = {
    findings: [{ id: 'R1', severity: 'should', text: `proposal.md Scope "a rule": the result in \`${cited}\` shows it; see also ${sibling}.` }],
    observations: [{ criterion: 'criterion 2', intent: 'change', result: 'fail', evidence: 'exit code in %TEMP%\\hb-x\\exit.txt, 1' }],
  };
  const res = saveGrill(dir, 'grill-risk', out);
  assert.equal(res.status, 0, res.stderr);
  const lines = warnings(res);
  assert.equal(lines.length, 2, res.stderr);
  assert.ok(lines.some((l) => l.includes('R1') && l.includes(cited)), res.stderr);
  assert.ok(lines.some((l) => l.includes('criterion 2') && l.includes('%TEMP%\\hb-x\\exit.txt')), res.stderr);
  assert.equal(res.stdout, `grill-risk round 1 sha256 ${hash32(path.join(dir.art, 'rounds/1/grill-risk.json'))}\n`);
});

test('save-synthesis warns on temp citations', () => {
  const dir = besideTmp();
  for (const g of ['grill-structure', 'grill-risk']) assert.equal(saveGrill(dir, g, { findings: [] }).status, 0);
  const cited = path.join(os.tmpdir(), 'hb-DH-1-synthesize-r1-x', 'request.json');
  const res = saveSynthesis(dir, { findings: [{ id: 'F1', severity: 'blocker', text: `proposal.md Scope "a rule": the request (${cited}) fails` }] });
  assert.equal(res.status, 0, res.stderr);
  const lines = warnings(res);
  assert.equal(lines.length, 1, res.stderr);
  assert.ok(lines[0].includes('F1') && lines[0].includes(cited), res.stderr);
  const saved = path.join(dir.art, 'rounds/1/synthesis.json');
  const material = readJson(saved).findings.filter((f) => ['blocker', 'should'].includes(f.severity)).length;
  assert.equal(res.stdout, `round 1: ${material} material finding(s)\nsave-synthesis round 1 sha256 ${hash32(saved)}\n`);
});

test('no warning inside the run', () => {
  // Both folders lie under os.tmpdir(), where a real run's checkout or artifacts folder may also be, with a space of their own.
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'hb-checkout '));
  const art = fs.mkdtempSync(path.join(os.tmpdir(), 'hb-artifacts '));
  const dir = groomDir(cwd, art);
  const cited = path.join(art, 'step-evidence', 'grill-risk-r1', 'result.json');
  const finding = { id: 'R1', severity: 'should', text: `proposal.md Scope "a rule": see ${cited} and ${path.join(cwd, 'src', 'a.mjs')}` };
  const grill = saveGrill(dir, 'grill-risk', { findings: [finding], observations: [{ criterion: 'criterion 2', intent: 'change', result: 'pass', evidence: cited }] });
  assert.equal(grill.status, 0, grill.stderr);
  assert.deepEqual(warnings(grill), []);
  assert.equal(saveGrill(dir, 'grill-structure', { findings: [] }).status, 0);
  const synthesis = saveSynthesis(dir, { findings: [finding] });
  assert.equal(synthesis.status, 0, synthesis.stderr);
  assert.deepEqual(warnings(synthesis), []);
});
