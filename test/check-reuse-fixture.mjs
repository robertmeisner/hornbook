// The fixtures of the check-reuse tests (DH-55, DH-931, DH-969): a temp repo that is its own host project, a tiered one with an
// afterFix tier, and the gate's post-fix step. A helper, not a test: its name is not one npm test runs.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { checksKey } from '../src/run-verify.mjs';
import { TEST_TMP } from './temp-root.mjs';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
export const GATE = path.join(root, 'components/workflows/.shared/gate.mjs');
export const SHARED = '.archon/workflows/hornbook/.shared';
const tmp = (p) => fs.mkdtempSync(path.join(TEST_TMP, p));
// The execution contract each mkRepo result records: the runtime running the gate and its default check limit.
export const EXECUTION = { node: process.version, platform: process.platform, arch: process.arch, limitSeconds: 3600 };

// A temp git repo that is also its own host project, with the gate's shared files and the r1 release copy of checks.json.
export function mkRepo() {
  const repo = tmp('hb-reuse-repo-');
  const side = tmp('hb-reuse-out-');
  const out = path.join(side, 'artifacts');
  fs.mkdirSync(out);
  // Forward slashes and plain quotes behave the same under cmd.exe and sh.
  const marker = path.join(side, 'marker').replace(/\\/g, '/');
  const git = (...a) => {
    const r = spawnSync('git', a, { cwd: repo, encoding: 'utf8', windowsHide: true });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout.trim();
  };
  git('init', '-q');
  fs.appendFileSync(path.join(repo, '.git/info/exclude'), '\n.archon/\n.harness/\n');
  git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'init');
  const config = { test: `node -e "require('fs').appendFileSync(process.argv[1],'x')" "${marker}"` };
  const write = (rel, data) => { const f = path.join(repo, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify(data)); };
  const setConfig = (c) => write(`${SHARED}/checks.json`, c);
  setConfig(config);
  write(`${SHARED}/identity.json`, { release: 'r1' });
  write(`.harness/releases/r1/${SHARED.replace('.archon/workflows/', 'archon/')}/checks.json`, config);
  // This fixture is its own run, even when the suite runs inside an outer harness node. None of these cases tests the
  // stop path or slot admission, so they do not wait out the check grace or scan the busy machine for a heavy slot.
  const env = { ...process.env, WORKFLOW_ID: 'run', HB_HEAVY_CHECKS: '0', HB_TEST_CHECK_GRACE_MS: '0' };
  delete env.ARCHON_NODE_EXECUTION;
  // The launching workflow's inputs would be read against this temp repo; a case names its own when it needs one.
  delete env.HB_INTEGRATION_BRANCH;
  delete env.HB_FULL_PASS_HEAD;
  delete env.HB_CHANGED_BASE;
  delete env.HB_QUICK_PASS_TREE;
  delete env.HB_NO_FAILED_CHECK;
  const gate = (...a) => spawnSync(process.execPath, [GATE, 'checks', out, ...a], { cwd: repo, encoding: 'utf8', env, windowsHide: true });
  const marks = () => (fs.existsSync(marker) ? fs.readFileSync(marker, 'utf8').length : 0);
  const entries = () => JSON.parse(fs.readFileSync(path.join(out, 'checks.json'), 'utf8'));
  return { repo, out, config, git, gate, marks, entries, setConfig, write, env };
}

// Writes the fix receipt for round n at the current HEAD and runs the gate's post-fix checks; returns their checks.json.
export function postFixAt(r, n, extraEnv = {}) {
  const head = r.git('rev-parse', 'HEAD');
  const tree = r.git('rev-parse', 'HEAD^{tree}');
  fs.mkdirSync(path.join(r.out, 'fixes'), { recursive: true });
  fs.writeFileSync(path.join(r.out, 'fixes', `${String(n).padStart(2, '0')}.json`), JSON.stringify({ n, reviewed: head, head, tree }));
  const env = { ...process.env, WORKFLOW_ID: 'run', HB_HEAVY_CHECKS: '0', HB_TEST_CHECK_GRACE_MS: '0', ARCHON_NODE_EXECUTION: JSON.stringify({ runId: 'run', path: `fix-check-r${n}` }) };
  delete env.HB_INTEGRATION_BRANCH;
  delete env.HB_FULL_PASS_HEAD;
  delete env.HB_CHANGED_BASE;
  delete env.HB_QUICK_PASS_TREE;
  delete env.HB_NO_FAILED_CHECK;
  Object.assign(env, extraEnv);
  const result = spawnSync(process.execPath, [GATE, 'post-fix', r.out, String(n), String(n)], { cwd: r.repo, env, encoding: 'utf8', windowsHide: true });
  assert.equal(result.status, 0, result.stderr);
  return path.join(r.out, 'post-fix', String(n), 'checks.json');
}

// DH-931, DH-969, DH-1239: a repo whose release ships a check-tiers.json with an afterFix tier. Each command appends its tier's letter to one
// marker (Q quick, F full, A afterFix); the afterFix one also records the HB_FULL_PASS_HEAD, HB_CHANGED_BASE and HB_QUICK_PASS_TREE it was
// given, and every one the HB_NO_FAILED_CHECK (sign). `failing(true)` makes the afterFix check fail until `failing(false)`. `exit` makes the afterFix check fail; `report: false` makes it write no HB_TEST_RESULTS report, so its result cannot be reused.
export function tieredRepo({ exit = 0, extra = {}, report = true, second = false } = {}) {
  const r = mkRepo();
  const side = path.dirname(r.out);
  const [marker, seen, script] = ['marker', 'seen', 'tier.cjs'].map((f) => path.join(side, f).replace(/\\/g, '/'));
  fs.writeFileSync(script, "const fs = require('fs'), [marker, seen, letter, code, report] = process.argv.slice(2);\nfs.appendFileSync(marker, letter);\nfs.writeFileSync(seen + '.sign', process.env.HB_NO_FAILED_CHECK || 'unset');\nif (letter === 'A') { fs.writeFileSync(seen, process.env.HB_FULL_PASS_HEAD || 'unset'); fs.writeFileSync(seen + '.base', process.env.HB_CHANGED_BASE || 'unset'); fs.writeFileSync(seen + '.tree', process.env.HB_QUICK_PASS_TREE || 'unset'); }\nif (process.env.HB_TEST_RESULTS && report !== '0') fs.writeFileSync(process.env.HB_TEST_RESULTS, JSON.stringify([{ id: 't', status: 'passed' }]));\nprocess.exit(letter === 'A' && fs.existsSync(seen + '.fail') ? 1 : Number(code));\n");
  // `second` adds an afterFix command of its own that writes a valid report and leaves no mark.
  const other = path.join(side, 'other.cjs').replace(/\\/g, '/');
  fs.writeFileSync(other, "require('fs').writeFileSync(process.env.HB_TEST_RESULTS, JSON.stringify([{ id: 'u', status: 'passed' }]));\n");
  const cmd = (letter, code = 0, written = 1) => `node "${script}" "${marker}" "${seen}" ${letter} ${code} ${written}`;
  const tiers = { quick: { test: cmd('Q') }, full: { test: cmd('F') }, afterFix: { test: cmd('A', exit, report ? 1 : 0), ...(second && { second: `node "${other}"` }), ...extra }, singleTest: ['node', '{test}'] };
  r.write(`${SHARED}/check-tiers.json`, tiers);
  r.write(`.harness/releases/r1/${SHARED.replace('.archon/workflows/', 'archon/')}/check-tiers.json`, tiers);
  const commit = (name = 'fix.txt') => { fs.writeFileSync(path.join(r.repo, name), 'x'); r.git('add', name); r.git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', name); };
  const key = (tier) => checksKey(r.git('rev-parse', 'HEAD^{tree}'), { tier, contract: tiers }, 'r1');
  // The run's claim baseline as the run's provenance.json and the host's launch record (the project's runs.jsonl) name it.
  // `start` is the commit the run began at.
  const pin = ({ base = r.git('rev-parse', 'HEAD'), start = base, recorded = base, run = 'run', row = 'run' } = {}) => {
    fs.writeFileSync(path.join(r.out, 'provenance.json'), JSON.stringify({ run, claimBaseline: base, baseline: start }));
    fs.writeFileSync(path.join(r.repo, '.harness/runs.jsonl'), `${JSON.stringify({ run: row, workflow: 'hornbook-task', deliveryLaunch: { claimBaseline: recorded } })}\n`);
    return base;
  };
  return { ...r, tiers, commit, key, pin, letters: () => (fs.existsSync(marker) ? fs.readFileSync(marker, 'utf8') : ''), seen: () => fs.readFileSync(seen, 'utf8'), base: () => fs.readFileSync(`${seen}.base`, 'utf8'), tree: () => fs.readFileSync(`${seen}.tree`, 'utf8'), sign: () => fs.readFileSync(`${seen}.sign`, 'utf8'),
    failing: (on) => (on ? fs.writeFileSync(`${seen}.fail`, '') : fs.rmSync(`${seen}.fail`)) };
}
