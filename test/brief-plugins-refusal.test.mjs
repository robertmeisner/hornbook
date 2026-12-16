// DH-2197: while the pump's workflow plugin refusal is the newest launch outcome in runs.jsonl, hb brief's first best
// next move is the person's trust step with hb trust <main checkout>; a later run launch row drops it.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { brief, briefText } from '../src/brief.mjs';
import { statePath } from '../src/names.mjs';
import { workflowPluginsProblem } from '../src/workflow-plugins.mjs';
import { fixtures } from './backlog-helpers.mjs';

process.env.HB_FETCH_WINDOW = '0';

const NOW = '2026-12-15T12:00:00.000Z';
const CHECKOUT = '/work/demo project';
const TEXT = `Workflow plugins are not ready: claude plugin list --json is unreadable: workspace not trusted. Claude config folder: default. Accept Claude Code workspace trust once in the main checkout ${JSON.stringify(CHECKOUT)} under this folder: start claude there and accept its trust dialog. Commit and push .claude/skills/hb-read-guard/ to the run base branch "main". Or opt out with archon.workflowPlugins: []. Nothing launched.`;
const blocked = { launchBlocked: 'workflow-plugins', text: TEXT, workflow: 'hornbook-groom', task: 'DH-5', actor: 'claude:coordinator', at: '2026-12-15T11:50:00.000Z' };
const launched = { launch: 'l-1', run: 'run-1', workflow: 'hornbook-groom', task: 'DH-5', at: '2026-12-15T11:55:00.000Z' };

const { project } = fixtures.tasks(0);
const plugin = { id: 'read-guard', name: 'hb-read-guard', dir: 'hb-read-guard' };
fs.mkdirSync(statePath(project), { recursive: true });
const movesWith = (...rows) => {
  fs.writeFileSync(statePath(project, 'runs.jsonl'), rows.map((r) => `${JSON.stringify(r)}\n`).join(''));
  const result = brief(project, { fetch: false, now: NOW, archon: { runs: () => ({ runs: [] }), get: () => ({}) } });
  assert.ok(Array.isArray(result.nextMoves), JSON.stringify(result.nextMoves));
  return { moves: result.nextMoves, text: briefText(result, NOW) };
};
const trustMove = (m) => m.command.startsWith('hb trust') || /workspace trust/.test(`${m.action} ${m.reason}`);

test('the pump refusal newest in runs.jsonl puts the trust step first', () => {
  const { moves, text } = movesWith(launched, blocked);
  assert.equal(moves[0]?.command, "hb trust '/work/demo project'");
  assert.match(`${moves[0].action} ${moves[0].reason}`, /workspace trust/);
  assert.match(moves[0].reason, /hornbook-groom of DH-5/);
  assert.ok(text.includes(`1. ${moves[0].action}`), text);
});

test('a run launch row after the refusal drops the trust step', () => {
  const { moves } = movesWith(blocked, { ...launched, at: '2026-12-15T11:58:00.000Z' });
  assert.ok(!moves.some(trustMove), JSON.stringify(moves));
});

// DH-2216: a probe that passes leaves a resume row, which ends the stop even when no run launches after it.
test('a resume row after the refusal drops the trust step', () => {
  const resumed = { launchResumed: 'workflow-plugins', workflow: 'hornbook-groom', task: 'DH-5', actor: 'claude:coordinator', at: '2026-12-15T11:58:00.000Z' };
  const { moves } = movesWith(blocked, resumed);
  assert.ok(!moves.some(trustMove), JSON.stringify(moves));
});

test('a refusal whose plugin list only timed out puts the retry first and no trust step', () => {
  const text = workflowPluginsProblem(project, { archon: {}, plugins: [plugin] }, [plugin], {
    noWorktree: true, env: {}, list: () => ({ ok: false, status: null, stdout: '', stderr: '', error: Object.assign(new Error('spawnSync claude ETIMEDOUT'), { code: 'ETIMEDOUT' }) }),
  }).message;
  const { moves } = movesWith(launched, { ...blocked, text });
  assert.match(moves[0]?.action ?? '', /retry the workflow plugin check/);
  assert.match(moves[0].command, /^hb watch --all --as /);
  assert.ok(!moves.some(trustMove), JSON.stringify(moves));
});
