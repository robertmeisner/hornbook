// DH-1221: a workflow step compacts its context at about 200,000 tokens instead of growing to 300,000-480,000.
// stepEnv sets CLAUDE_AUTOCOMPACT_PCT_OVERRIDE to 20 unless the run's environment already holds a non-blank value.
// The real-engine case shows the pinned Archon hands the percentage to a step while dropping the
// CLAUDE_CODE_* window controls at startup, and that hb's run config (DH-2824) hands it the switch that keeps a flagged
// step on its model, which the environment cannot; it is opt-in, model-free and uses a fresh home under TEST_TMP.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { PROVIDER_RECEIPTS } from '../src/archon-home.mjs';
import { workflowArgs } from '../src/archon-cli.mjs';
import { stepEnv } from '../src/node-env.mjs';
import { storeDir } from '../src/util.mjs';
import { pinnedEngine } from './archon-fixtures.mjs';

const home = path.join(TEST_TMP, 'home');
const BASE = { HB_HOME: home, PATH: '/bin' };

test('stepEnv gives a step the 20 percent compaction default when the run environment holds none', () => {
  const env = stepEnv({ ...BASE });
  assert.equal(env.CLAUDE_AUTOCOMPACT_PCT_OVERRIDE, '20');
  assert.equal(env.DISABLE_AUTOUPDATER, '1', 'the agent CLI still does not update itself');
});

test('a non-blank ambient percentage is kept as it is', () => {
  assert.equal(stepEnv({ ...BASE, CLAUDE_AUTOCOMPACT_PCT_OVERRIDE: '30' }).CLAUDE_AUTOCOMPACT_PCT_OVERRIDE, '30');
});

test('a blank ambient percentage is replaced by the default', () => {
  for (const blank of ['', '   ']) {
    assert.equal(stepEnv({ ...BASE, CLAUDE_AUTOCOMPACT_PCT_OVERRIDE: blank }).CLAUDE_AUTOCOMPACT_PCT_OVERRIDE, '20', JSON.stringify(blank));
  }
});

const PLATFORM = `${process.platform}-${process.arch}`;
const ASSET = { 'linux-x64': 'archon-linux-x64', 'darwin-arm64': 'archon-darwin-arm64', 'win32-x64': 'archon-windows-x64.exe' }[PLATFORM];
const SOURCE = process.env.HB_TEST_SOURCE_STORE ?? storeDir();
const PIN = pinnedEngine().version;
const BIN = ASSET ? path.join(SOURCE, 'tools/archon', PIN, ASSET) : null;
const RECEIPT = path.join(SOURCE, 'tools/archon', PIN, 'plugins/installed/coleam00/Archon/plugins/provider-claude/receipt.json');
const HAVE = Boolean(BIN && fs.existsSync(BIN) && fs.statSync(BIN).size > 0 && fs.existsSync(RECEIPT));

test('the pinned Archon hands the percentage to a step and drops the CLAUDE_CODE_* window', {
  skip: process.env.HB_DH1131_REAL_ARCHON_TEST !== '1' || !HAVE,
}, () => {
  const root = fs.mkdtempSync(path.join(TEST_TMP, 'dh-1221-real-'));
  const archonHome = path.join(root, 'archon-home');
  const project = path.join(root, 'project');
  fs.mkdirSync(path.join(archonHome, ...PROVIDER_RECEIPTS, 'provider-claude'), { recursive: true });
  fs.mkdirSync(path.join(project, '.archon/workflows/dh1221'), { recursive: true });
  fs.copyFileSync(RECEIPT, path.join(archonHome, ...PROVIDER_RECEIPTS, 'provider-claude/receipt.json'));
  fs.writeFileSync(path.join(project, '.archon/workflows/dh1221/dh1221.yaml'), [
    'name: dh1221',
    'description: prints the compaction environment a step sees',
    'provider: claude',
    'nodes:',
    '  - id: echo',
    '    bash: |',
    '      set -euo pipefail',
    '      echo "CLAUDE_AUTOCOMPACT_PCT_OVERRIDE=${CLAUDE_AUTOCOMPACT_PCT_OVERRIDE:-unset}"',
    '      echo "CLAUDE_CODE_AUTO_COMPACT_WINDOW=${CLAUDE_CODE_AUTO_COMPACT_WINDOW:-unset}"',
    '      echo "CLAUDE_CODE_DISABLE_REFUSAL_FALLBACK=${CLAUDE_CODE_DISABLE_REFUSAL_FALLBACK:-unset}"',
  ].join('\n') + '\n');
  const git = (...args) => execFileSync('git', args, { cwd: project, encoding: 'utf8', stdio: 'pipe', windowsHide: true });
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 'tests@example.invalid');
  git('config', 'user.name', 'hb tests');
  fs.writeFileSync(path.join(project, 'a.txt'), 'x\n');
  git('add', '-A');
  git('commit', '-qm', 'fixture');
  // The environment hb builds for a run's steps, with two controls set the pinned engine must strip.
  const base = { ...process.env, CLAUDE_CODE_AUTO_COMPACT_WINDOW: '200000', CLAUDE_CODE_DISABLE_REFUSAL_FALLBACK: '1' };
  delete base.CLAUDE_AUTOCOMPACT_PCT_OVERRIDE;
  const env = stepEnv({
    ...base, HB_HOME: path.join(root, 'hb-home'), ARCHON_HOME: archonHome, HOME: archonHome, USERPROFILE: archonHome, DO_NOT_TRACK: '1',
  }, { preview: true });
  const step = (...config) => {
    const run = spawnSync(BIN, workflowArgs(PIN, ['workflow', 'run', 'dh1221', '--dry-run', '--json', '--exec-code', ...config]), {
      cwd: project, env, encoding: 'utf8', windowsHide: true, timeout: 120000,
    });
    assert.equal(run.status, 0, `${run.stdout}\n${run.stderr}`);
    return JSON.parse(run.stdout).trace.map((node) => node.output ?? '').join('\n');
  };
  const output = step('--config', path.join(import.meta.dirname, '../src/step-run-config.yaml'));
  assert.match(output, /CLAUDE_AUTOCOMPACT_PCT_OVERRIDE=20/, output);
  assert.match(output, /CLAUDE_CODE_AUTO_COMPACT_WINDOW=unset/, output);
  assert.match(output, /CLAUDE_CODE_DISABLE_REFUSAL_FALLBACK=1/, output);
  const bare = step();
  assert.match(bare, /CLAUDE_CODE_DISABLE_REFUSAL_FALLBACK=unset/, bare);
});
