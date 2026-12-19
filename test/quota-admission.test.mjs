import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { preflightReport, prepareRun } from '../src/archon.mjs';
import { deliver } from '../src/deliver.mjs';
import { writeFile } from '../src/util.mjs';
import { project, standIn, variant } from './profile-run-fixture.mjs';

function stopped(t) {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-11-28T12:00:00Z') });
  const { p, subFolder, root } = project();
  fs.cpSync(path.join(import.meta.dirname, 'fixtures/quota/claude-home'), subFolder, { recursive: true });
  process.env.CODEX_HOME = path.join(root, 'codex');
  process.env.HB_CLAUDE_CONFIG_DIR = root;
  process.env.WORK_CLAUDE_KEY = 'synthetic';
  return { p, subFolder, root };
}

function advice(text) {
  for (const part of ['claude at limit', '2026-12-01', 'work', 'docs/guide/models.md#subscription-reset', '--override-quota']) assert.ok(text.includes(part), text);
}

test('preview and fresh launch use the implicit subscription folder, not an API key or unrelated folder', (t) => {
  const { p, root } = stopped(t);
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

test('READY delivery checks the build before claim and forwards an explicit override', async (t) => {
  const { p, subFolder } = stopped(t);
  process.env.HB_CLAUDE_CONFIG_DIR = subFolder;
  fs.mkdirSync(path.join(p, '.git'));
  writeFile(path.join(p, '.archon/workflows/hornbook/hornbook-task/hornbook-task.yaml'), variant({ provider: 'claude', model: 'opus' }).replace('name: demo', 'name: hornbook-task'));
  writeFile(path.join(p, '.harness/releases/test/release.json'), JSON.stringify({ id: 'test', archon: { provider: 'claude' } }));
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
  const overridden = await run(true);
  assert.deepEqual(calls, ['claim', ['hornbook-task', true]], overridden.reason);
});
