import { spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { prepareRun } from '../src/run-prepare.mjs';
import { preflightReport } from '../src/run-preflight-report.mjs';
import { deliver } from '../src/deliver.mjs';
import { writeFile } from '../src/util.mjs';
import { project, standIn, variant } from './profile-run-fixture.mjs';
import { restoreEnv } from './restore-env.mjs';
import { sealRelease } from './release-fixture.mjs';

const nativeEnv = process.env;
function stopped(t, workflow) {
  t.after(restoreEnv('CODEX_HOME', 'HB_CLAUDE_CONFIG_DIR', 'WORK_CLAUDE_KEY', 'HB_HOME', 'ARCHON_HOME', 'HB_SHIM_LOG', 'NODE_OPTIONS'));
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-11-28T12:00:00Z') });
  const { p, subFolder, root } = project({ workflow });
  fs.cpSync(path.join(import.meta.dirname, 'fixtures/quota/claude-home'), subFolder, { recursive: true });
  process.env.CODEX_HOME = path.join(root, 'codex');
  process.env.HB_CLAUDE_CONFIG_DIR = root;
  process.env.WORK_CLAUDE_KEY = 'synthetic';
  return { p, subFolder, root };
}

function advice(text) {
  for (const part of ['claude at limit', '2026-12-01', 'profiles: work', 'hb guide models#subscription-reset', '--override-quota']) assert.ok(text.includes(part), text);
}

test('preview and fresh launch use the implicit subscription folder, not an API key or unrelated folder', (t) => {
  const { p, root } = stopped(t);
  assert.ok(process.env === nativeEnv, 'quota fixture must keep native process.env');
  standIn(root);
  const preview = (options) => preflightReport(p, 'demo', { noWorktree: true, auth: () => ({ claude: true }), ...options });
  const refused = preview();
  assert.equal(refused.ok, false);
  advice(refused.lines.join('\n'));
  const starts = [];
  const launch = (options) => starts.push(prepareRun(p, 'demo', '', { noWorktree: true, ...options }));
  assert.throws(() => launch(), (e) => { advice(e.message); return true; });
  assert.equal(starts.length, 0);
  assert.equal(preview({ profile: 'work' }).ok, true);
  const override = { overrideQuota: true };
  assert.equal(preview(override).ok, true);
  advice(preview(override).lines.join('\n'));
  assert.equal(preview({ ...override, auth: () => ({ claude: false }) }).ok, false);
  launch(override);
  advice(starts[0].warnings.join('\n'));
  t.mock.timers.setTime(Date.parse('2026-12-02T00:00:00Z'));
  assert.equal(preview().ok, true);
  launch();
  assert.equal(starts.length, 2);
});

for (const mode of ['conventional', 'implicit profile']) test(`READY delivery checks the ${mode} build before claim and forwards an explicit override`, async (t) => {
  const { p, subFolder } = stopped(t, 'hornbook-task');
  fs.mkdirSync(path.join(p, '.git'));
  if (mode === 'conventional') {
    process.env.HB_CLAUDE_CONFIG_DIR = subFolder;
    writeFile(path.join(p, '.harness/releases/test/release.json'), JSON.stringify({ id: 'test', archon: { provider: 'claude' } }));
    sealRelease(path.join(p, '.harness/releases/test'));
  }
  const actor = 'codex:worker';
  const calls = [];
  const run = (overrideQuota) => deliver(p, 'DH-1', actor, {
    overrideQuota, admission: 'confirmed capacity', recordAdmission() {}, sayAdmission() {}, refreshRefs: () => ({ ok: true }),
    runs: () => ({ runs: [], total: 0 }), readJournals: () => [], deliveryRuns: () => [],
    task: (_, [cmd]) => {
      if (cmd === 'claim') calls.push(cmd);
      const base = { ledger: 'l', version: 'v' };
      if (cmd === 'history') return { ...base, history: [] };
      if (cmd === 'show') return { ...base, meta: { coordinator: actor }, sections: {} };
      return { ...base, stage: calls.length ? 'IMPLEMENTING' : 'READY', claim: calls.length ? { actor: { id: actor } } : null, open: { task: [], code: [] }, children: [] };
    },
    launch: (_, workflow, message, options) => { calls.push([workflow, options.overrideQuota]); return { verdict: 'blocked' }; },
  });
  const result = await run(false);
  assert.deepEqual(calls, []);
  assert.match(result.reason, /claude at limit.*--override-quota/s);
  if (mode === 'implicit profile') advice(result.reason);
  const overridden = await run(true);
  assert.deepEqual(calls, ['claim', ['hornbook-task', true]], overridden.reason);
});

test('JSON preflight carries the stop and override advice without mixing plain text into stdout', (t) => {
  const { p, root } = stopped(t);
  const clock = `data:text/javascript,Date.now=()=>${Date.now()}`;
  const result = spawnSync(process.execPath, ['--import', clock, path.join(import.meta.dirname, '../bin/hb.mjs'),
    'run', 'demo', '--preflight', '--override-quota', '--no-worktree', '--json', '--project', p], {
    windowsHide: true, encoding: 'utf8', env: { ...process.env, NODE_OPTIONS: '', PATH: root, HB_HOME: root, ARCHON_HOME: path.join(root, 'archon') },
  });
  assert.ok(result.stdout.startsWith('{'), `${result.status}: ${result.stdout} ${result.stderr}`);
  advice(JSON.parse(result.stdout).lines.join('\n'));
});

test('a conventional Codex step stops at 95% but not on an API-key login', (t) => {
  const { p } = stopped(t);
  const home = process.env.CODEX_HOME;
  writeFile(path.join(home, 'sessions/usage.jsonl'), JSON.stringify({ timestamp: new Date().toISOString(), payload: {
    type: 'token_count', rate_limits: { primary: { used_percent: 95, window_minutes: 300, resets_at: '2026-12-01T00:00:00Z' } },
  } }));
  writeFile(path.join(p, '.harness/releases/test/release.json'), JSON.stringify({ id: 'test', archon: { provider: 'codex' } }));
  sealRelease(path.join(p, '.harness/releases/test'));
  writeFile(path.join(p, '.archon/workflows/hornbook/demo/demo.yaml'), variant({ provider: 'codex', model: 'demo' }));
  const preview = () => preflightReport(p, 'demo', { noWorktree: true, auth: () => ({ codex: true }) });
  assert.match(preview().lines.join('\n'), /unmet: quota codex 95% used/);
  writeFile(path.join(home, 'auth.json'), JSON.stringify({ OPENAI_API_KEY: 'synthetic' }));
  assert.equal(preview().ok, true);
});
