import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { removeFolder } from './remove-folder.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { variantFile } from '../src/provider-profiles.mjs';
import { toolPath } from '../src/tools.mjs';
import { transcriptFolder } from '../src/evidence.mjs';
import { hashFile, sha256, treeHash, walk, writeFile, writeJson } from '../src/util.mjs';

const root = fs.mkdtempSync(path.join(TEST_TMP, 'hb-coverage-'));
test.after(() => removeFolder(root));
const home = path.join(root, 'home');
const env = { HOME: home, USERPROFILE: home, HB_HOME: home, ARCHON_HOME: path.join(home, 'archon'),
  CODEX_HOME: path.join(home, '.codex'), PATH: '/usr/bin:/bin', ...process.platform === 'win32' && { SystemRoot: process.env.SystemRoot, PATH: process.env.PATH } };
// Keep the isolated PATH, but expose the runner's Python with tomllib on macOS.
if (process.platform === 'darwin') {
  const python = spawnSync('python3', ['-c', 'import sys, tomllib; print(sys.executable)'], { encoding: 'utf8', windowsHide: true });
  assert.equal(python.status, 0, python.stderr);
  fs.symlinkSync(python.stdout.trim(), path.join(root, 'python3'));
  env.PATH = root + path.delimiter + env.PATH;
}
const state = path.join(root, '.hornbook');
const dir = path.join(state, 'releases/r1');
const task = 'hornbook-task', groom = 'hornbook-groom', review = 'hornbook-recheck';
const bin = { [process.platform + '-' + process.arch]: process.platform === 'win32' ? 'rtk.exe' : 'rtk' };
const pin = { version: '1.3.0', bin };
const old = toolPath('rtk', { ...pin, version: '1.1.0' }, env);
for (const file of [old, toolPath('rtk', pin, env)]) writeFile(file, 'offline');
const command = '"' + old.replaceAll('\\', '/') + '" hook codex';
const hook = path.join(root, '.codex/hooks.json');
writeJson(hook, { hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command }] }] } });
writeJson(path.join(state, 'local.json'), { entries: [{ kind: 'codex-hook', command, file: hook }], skipped: [] });
const identity = { event_name: 'pre_tool_use', hooks: [{ async: false, command, timeout: 600, type: 'command' }], matcher: 'Bash' };
writeFile(path.join(env.CODEX_HOME, 'config.toml'), '[hooks.state.' + JSON.stringify(hook + ':pre_tool_use:0:0') + ']\ntrusted_hash = "sha256:' + sha256(JSON.stringify(identity)) + '"\n');
const files = {};
const profiles = ['mixed', 'other'].map(id => {
  const models = {}, variants = {};
  for (const [workflow, node] of [[task, 'implement'], [groom, 'grill-r1'], [review, 'review']]) {
    const provider = id === 'mixed' && workflow !== review ? 'codex' : 'claude';
    models[workflow] = { [node.replace('-r1', '')]: { provider, model: 'demo' } };
    const file = variantFile(dir, id, workflow);
    const prompt = workflow === groom ? 'Read .shared/egm/structural.md' : '# Ponytail';
    // The task build stands at high, so a card can lower it, and has a review step beside the build (DH-2834).
    const effort = workflow === task ? 'high' : 'low';
    if (workflow === task) models[workflow].review = { provider, model: 'demo' };
    const yaml = `name: ${workflow}
effort: ${effort}
nodes:
${(workflow === task ? [node, 'review-r1'] : [node]).map(step => `  - id: ${step}
    provider: ${provider}
    model: demo
    effort: ${effort}
    systemPrompt: policy
    prompt: |
      ${prompt}
      private-prompt
`).join('')}`;
    writeFile(file, yaml);
    variants[workflow] = hashFile(file);
    if (id === 'other') {
      const rel = '.archon/workflows/hornbook/' + workflow + '/' + workflow + '.yaml';
      writeFile(path.join(root, rel), yaml);
      files[rel] = hashFile(path.join(root, rel));
    }
  }
  return { id, models, variants, accounts: {}, providers: ['claude', 'codex'] };
});
writeJson(path.join(state, 'ledger.json'), { files, reused: {}, preexisting: {}, release: 'r1' });
const providerProfiles = { runtime: 'profile-selection', profiles };
writeJson(path.join(dir, 'provider-profiles.json'), providerProfiles);
const components = Object.fromEntries(['ds', 'egm', 'ponytail', 'rtk'].map(id => [id, { kind: id === 'rtk' ? 'tool' : 'plugin', enabled: true, version: id === 'rtk' ? pin.version : '1' }]));
const release = { id: 'r1', providerProfiles, components, plugins: [], skills: { ponytail: { component: 'ponytail' } },
  agents: ['claude'], tools: { rtk: pin, archon: { version: '0.19.0', bin: {} } }, archon: { provider: 'claude' }, gates: {}, jev: false, improvement: null, content: treeHash(dir, walk(dir)) };
writeJson(path.join(dir, 'release.json'), release);
writeJson(path.join(state, 'active.json'), { release: 'r1' });
const transcript = transcriptFolder(root, path.join(home, '.claude'));
const calls = { message: { content: [{ type: 'tool_use', name: 'Bash', id: 'a', input: { command: 'hb-rtk git private-command' } },
  { type: 'tool_use', name: 'Skill', id: 'b', input: { skill: 'ponytail' } }] } };
const rewrite = { attachment: { type: 'hook_success', hookEvent: 'PreToolUse', toolUseID: 'a',
  stdout: JSON.stringify({ hookSpecificOutput: { permissionDecisionReason: 'RTK auto-rewrite', updatedInput: { command: 'private-output' } } }) } };
function runs(withRewrite = true) {
  const lines = [task, groom, review].map((workflow, i) => {
    const p = profiles[i ? 0 : 1];
    const [logical] = Object.keys(p.models[workflow]);
    const node = i === 1 ? 'grill-r1' : logical;
    const artifacts = path.join(root, workflow);
    const line = { run: 'run-' + i, workflow, artifacts, release: 'r1', at: '2026-12-01T00:00:00Z', verdict: 'passed' };
    const session = 'private-session-' + i;
    const steps = { [node]: { provider: p.models[workflow][logical].provider, state: 'completed', origin: 'fresh', sessionIds: [session] } };
    if (i === 1) steps['grill-r2'] = { provider: 'codex', state: 'skipped', sessionIds: [] };
    writeJson(path.join(artifacts, 'run-record.json'), { ...line, workingPath: root, profile: { id: p.id, workflow, variant: p.variants[workflow] }, steps });
    writeFile(path.join(transcript, session + '.jsonl'), [calls, ...(withRewrite ? [rewrite] : [])].map(x => JSON.stringify(x)).join('\n'));
    return JSON.stringify(line);
  });
  writeFile(path.join(state, 'runs.jsonl'), lines.join('\n'));
}
runs();
writeFile(path.join(env.CODEX_HOME, 'sessions/2026/12/01/rollout-private-session-1.jsonl'), JSON.stringify(calls));
const trace = path.join(root, 'trace.cjs');
writeFile(trace, `const fs = require('node:fs');
for (const method of ['openSync', 'readFileSync']) {
  const original = fs[method];
  fs[method] = function(file, ...args) {
    if (/private-session/.test(file)) fs.appendFileSync('reads', (new Error().stack.includes('quota.mjs') ? 'quota' : 'other') + file.slice(-7) + '\\n');
    return original.call(this, file, ...args);
  };
}`);
function cli(json) {
  const r = spawnSync(process.execPath, ['--require', trace, path.resolve('bin/hb.mjs'), 'doctor', ...(json ? ['--json'] : [])], { cwd: root, env, encoding: 'utf8', windowsHide: true });
  assert.equal(r.status, 0, r.stderr || r.stdout.slice(-500));
  assert.doesNotMatch(r.stdout, /private-(session|command|prompt|output)/);
  return json ? JSON.parse(r.stdout) : r.stdout;
}
const report = cli(true);
assert.equal(report.profiles.status, 'ok', report.profiles.reason);
const text = cli(false);
test('privacy and metadata-only recheck', () => {
  const reads = fs.readFileSync(path.join(root, 'reads'), 'utf8');
  assert.match(reads, /other0.jsonl/);
  assert.match(reads, /quota1.jsonl/);
  assert.match(reads, /quota2.jsonl/);
  assert.doesNotMatch(reads, /other[12].jsonl/);
  const e = report.evidence.find(x => x.workflow === review);
  assert.equal(e?.profile, 'mixed');
  assert.equal(e.steps[0].provider, 'claude');
  assert.equal(e.steps[0].boundary, 'not-measured');
  assert.match(text, /hornbook-recheck: run .*profile mixed\nreview \(claude\): not measured/);
});
test('default profile covers Codex despite installed Claude workflows', () => {
  assert.equal(report.contexts.find(x => x.rule === 'policy').codexStep.state, 'advisory');
  assert.equal(report.coverage.profile, 'mixed');
  assert.ok(report.coverage.steps.some(s => s.id === 'implement' && s.provider === 'codex'));
  assert.match(text, /default profile mixed[\s\S]*hornbook-task.implement \(codex\)/);
});
test('guidance and direct skills stay distinct', () => {
  const [build, refinement] = report.evidence;
  assert.equal(report.components.find(c => c.id === 'egm').exercised, 'unknown');
  assert.equal(report.components.find(c => c.id === 'ds').exercised, 'unknown');
  assert.equal(report.components.find(c => c.id === 'ponytail').exercised, 'Skill: ponytail');
  assert.equal(build.steps[0].guidance.ponytail, 'inlined');
  assert.equal(build.steps[0].guidance.egm, 'absent');
  assert.equal(refinement.steps[0].guidance.egm, 'reference');
  assert.equal(refinement.steps[1].boundary, 'not-run');
  assert.match(text, /Ponytail inlined.*EGM absent/);
  assert.match(text, /EGM reference/);
});
test('recorded-profile rewrite stays with the build', () => {
  assert.equal(report.evidence[0].steps[0].counts.rewritten, 1);
  assert.equal(report.contexts.find(x => x.rule === 'rtk').claudeStep.state, 'advisory');
  assert.equal(report.evidence[0].profile, 'other');
  assert.match(text, /hornbook-task: run .*profile other\nimplement .*rewritten 1/);
});
test('a passed build alone supplies instructions without crediting a skill call', () => {
  const journal = path.join(state, 'runs.jsonl');
  writeFile(journal, fs.readFileSync(journal, 'utf8').split('\n')[0]);
  writeFile(path.join(transcript, 'private-session-0.jsonl'), JSON.stringify({ message: { content: [] } }));
  const result = cli(true);
  for (const id of ['ponytail', 'egm', 'ds']) assert.equal(result.components.find(c => c.id === id).exercised, 'unknown');
  assert.equal(result.evidence[0].steps[0].guidance.ponytail, 'inlined');
  assert.equal(result.evidence[0].steps[0].guidance.egm, 'absent');
  runs();
});
test('RTK approval, pin and explicit call without rewrite', () => {
  runs(false);
  const result = cli(true);
  assert.equal(result.rtk.codexHook, 'project hook (trusted)');
  assert.equal(result.rtk.hookVersion, '1.1.0');
  assert.equal(result.rtk.pin, '1.3.0');
  assert.equal(result.evidence[0].steps[0].counts.explicitRtk, 1);
  assert.equal(result.evidence[0].steps[0].counts.rewritten, 0);
  assert.match(cli(false), /project hook \(trusted\).*1\.1\.0.*pin 1\.3\.0[\s\S]*hb-rtk 1/);
});
const update = (workflow, edit) => {
  const file = path.join(root, workflow, 'run-record.json');
  const record = JSON.parse(fs.readFileSync(file, 'utf8'));
  edit(record);
  writeJson(file, record);
};

test('task effort overrides retain coverage only for the exact rewritten source', t => {
  t.after(runs);
  const yaml = fs.readFileSync(variantFile(dir, 'other', task), 'utf8');
  const guidance = source => {
    update(task, r => { r.profile.source = sha256(source); });
    return cli(true).evidence[0].steps[0].guidance;
  };
  // Runs started before DH-2834 had the review lowered with the build; later ones keep it at the planned level.
  const lowered = yaml.replaceAll('effort: high', 'effort: low');
  const [build, review] = yaml.split('  - id: review-r1\n');
  const kept = build.replaceAll('effort: high', 'effort: low') + '  - id: review-r1\n' + review;
  for (const source of [lowered, kept]) {
    assert.equal(guidance(source)?.ponytail, 'inlined');
    assert.equal(guidance(source.replace('# Ponytail', 'changed')), undefined);
  }
  assert.equal(guidance(kept.replace('effort: high', 'effort: medium')), undefined, 'a review level neither form writes');
});
test('archived run retains only the known journal profile in both reports', t => {
  t.after(runs);
  const file = path.join(state, 'runs.jsonl');
  const launch = { run: 'run-0', profile: { id: 'other', workflow: task, variant: profiles[1].variants[task] } };
  writeFile(file, JSON.stringify(launch) + '\n' + fs.readFileSync(file, 'utf8'));
  fs.unlinkSync(path.join(root, task, 'run-record.json'));
  const build = cli(true).evidence[0];
  assert.equal(build.problem, 'run record missing');
  assert.equal(build.profile, 'other');
  assert.equal(build.steps, undefined);
  assert.match(cli(false), /hornbook-task: run record missing.*recorded profile other/);
});
test('contradictory node state and provider binding withhold guidance and counts', t => {
  t.after(runs);
  update(task, r => { r.nodes = { implement: 'skipped' }; });
  update(groom, r => { r.bindings = { 'grill-r1': { provider: 'claude' } }; });
  for (const e of cli(true).evidence.slice(0, 2)) {
    assert.equal(e.steps[0].guidance, undefined);
    assert.equal(e.steps[0].boundary, 'not-measured');
  }
});
test('conflicting profiles, absent steps and mismatched providers never receive guidance', () => {
  update(task, r => { r.provenance = { profile: { ...r.profile, id: 'mixed' } }; });
  update(groom, r => { delete r.steps['grill-r1']; });
  update(review, r => { r.steps.review.provider = 'codex'; });
  const [build, refinement, recheck] = cli(true).evidence;
  assert.equal(build.profile, null);
  assert.match(build.steps[0].guidanceProblem, /conflicting/);
  assert.equal(refinement.steps.find(s => s.node === 'grill-r1').reason, 'missing step record');
  assert.equal(recheck.steps[0].guidanceProblem, 'provider mismatch');
  for (const e of [build, refinement, recheck]) assert.ok(e.steps.every(s => !s.guidance));
  runs();
});
test('unverified variant does not fall back, legacy uses installed workflows', () => {
  writeFile(variantFile(dir, 'mixed', task), 'changed');
  assert.equal(cli(true).coverage.source, 'unverified');
  assert.match(cli(false), /workflow coverage unavailable/);
  fs.unlinkSync(path.join(dir, 'provider-profiles.json'));
  writeJson(path.join(dir, 'release.json'), { ...release, providerProfiles: undefined });
  assert.equal(cli(true).coverage.source, 'installed');
  assert.match(cli(false), /installed workflows[\s\S]*hornbook-task.implement \(claude\)/);
});
