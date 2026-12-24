// Fixtures for test/ui-run-detail.test.mjs (DH-1230); not a test file. Synthetic runs live in an engine-home-shaped Archon
// workspace under the test Archon home (artifacts, Archon log, a source link to the checkout) with Claude transcripts in a
// test Claude folder, and a page is started against a stub console. No model call, no real Archon and not the person's homes.
import fs from 'node:fs';
import path from 'node:path';
import { setup, snapshot } from './backlog-helpers.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { statePath } from '../src/names.mjs';
import { openUi } from '../src/ui.mjs';
import { spawnScript } from '../src/ui-reads.mjs';
import { EventEmitter, T0, box, install, iso, optionsFor, output, pageUrl, stubArchon, until } from './ui-workflow-helpers.mjs';

process.env.HB_HOME = path.join(TEST_TMP, 'home');
export const ID = (n) => `${String(n).padStart(8, '0')}-0000-4000-8000-${String(n).padStart(12, '0')}`;
const S = (n) => `5e55${String(n).padStart(4, '0')}-0000-4000-8000-000000000000`;
const at = (s) => iso(s * 1000);
const writeJson = (file, v) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(v, null, 2)); };
const writeJsonl = (file, rows) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, `${rows.map((r) => (typeof r === 'string' ? r : JSON.stringify(r))).join('\n')}\n`); };

// One Archon workspace under the test Archon home, its source linked to `checkout`.
function workspace(name, checkout) {
  const ws = path.join(process.env.ARCHON_HOME, 'hornbook-engines', '0.17.1', 'workspaces', 'o', name);
  fs.mkdirSync(path.join(ws, 'logs'), { recursive: true });
  if (checkout) fs.symlinkSync(checkout, path.join(ws, 'source'));
  return ws;
}

const sub = (run, step, id, status, s, description) => ({ type: 'provider_event', workflow_id: run, step, attemptId: 'a1', ts: at(s), event: { type: 'subtask', taskId: id, status, ...(description ? { taskType: 'command_execution', description } : {}) } });
const assistant = (uuid, s, content, sid) => ({ type: 'assistant', uuid, timestamp: at(s), sessionId: sid, message: { content } });
const user = (uuid, s, content, sid) => ({ type: 'user', uuid, timestamp: at(s), sessionId: sid, message: { content } });
const hook = (uuid, s, sid, attachment) => ({ type: 'attachment', uuid, timestamp: at(s), sessionId: sid, attachment: { type: 'hook_success', ...attachment } });
const pre = (toolUseID, command, out) => ({ hookEvent: 'PreToolUse', toolUseID, command, stdout: JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', ...out } }) });

// The main run: a Codex `review` step read from the Archon log and a Claude `implement` step read from its transcript.
function mainRun(f) {
  const id = ID(1), sid = S(1);
  const art = path.join(f.ws, 'artifacts', 'runs', id);
  const workingPath = path.join(f.ws, 'worktrees', id);
  writeJson(path.join(art, 'run-record.json'), {
    run: id, workflow: 'hornbook-task', verdict: 'passed', startedAt: at(0), completedAt: at(600), workingPath, claudeConfig: { dir: f.claudeDir },
    bindings: {
      implement: { provider: 'claude', requestedModel: 'opus', resolvedModel: 'claude-opus-5-5', effort: 'high', sessions: [sid], instruction: 'short' },
      review: { provider: 'codex', requestedModel: 'gpt-6.2-sol', effort: 'xhigh', instruction: 'full' },
    },
    steps: {
      implement: { provider: 'claude', model: 'opus', state: 'completed', sessionIds: [sid], origin: 'fresh', resumeFrom: null },
      review: { provider: 'codex', model: 'gpt-6.1', state: 'completed', sessionIds: [], origin: 'fresh', resumeFrom: null },
    },
    stepUsage: { review: { durationMs: 60000, toolCalls: 5 }, implement: { durationMs: 90000, toolCalls: 4 } },
  });
  writeJson(path.join(art, 'review.json'), { verdict: 'fix', findings: [{ file: 'src/a.mjs', line: 3, note: 'Nested-Json-Marker' }] });
  fs.mkdirSync(path.join(art, 'notes'), { recursive: true });
  fs.writeFileSync(path.join(art, 'notes', 'plan.md'), '# Plan Heading\n\n- first **bold** item\n- `code` item\n\n<script>alert("md")</script>\n');
  fs.writeFileSync(path.join(art, 'build.log'), 'line one\n<b>Bold-Markup-Line</b> <script>alert(1)</script>\nneedle-in-log here\nlast line\n');
  fs.writeFileSync(path.join(art, 'stray.txt'), 'nobody names me\n');
  fs.symlinkSync(path.join(f.root, 'secret.txt'), path.join(art, 'link.txt'));
  fs.writeFileSync(path.join(f.root, 'secret.txt'), 'Outside-Secret-Marker\n');
  writeJsonl(path.join(f.ws, 'logs', `${id}.jsonl`), [
    { type: 'workflow_start', workflow_id: id, workflow_name: 'hornbook-task', working_path: workingPath },
    { type: 'node_start', step: 'review', ts: at(20) },
    { type: 'provider_event', step: 'review', attemptId: 'a1', ts: at(21), event: { type: 'agent_message_chunk', text: 'Review-Message-' } },
    { type: 'provider_event', step: 'review', attemptId: 'a1', ts: at(21), event: { type: 'agent_message_chunk', text: 'Marker reading the diff' } },
    sub(id, 'review', 'c1', 'started', 30, 'git status --short'),
    sub(id, 'review', 'c1', 'completed', 32),
    sub(id, 'review', 'c2', 'started', 40, 'npm test -- test/a.test.mjs'),
    sub(id, 'review', 'c2', 'failed', 45),
    sub(id, 'review', 'c3', 'started', 50, `cat ${art}/notes/plan.md`),
    { type: 'provider_event', step: 'review', attemptId: 'a1', ts: at(52), event: { type: 'hook', hookId: 'k1', hookEvent: 'PreToolUse', command: 'rtk hook codex', status: 'succeeded', exitCode: 0 } },
    { type: 'node_complete', step: 'review', ts: at(60) },
  ]);
  writeJsonl(path.join(f.claudeFolder(workingPath), `${sid}.jsonl`), [
    { type: 'system', subtype: 'init', uuid: 'i1', timestamp: at(1), sessionId: sid, skills: ['hb-delivery:hb-delivery'], plugins: [{ source: 'hb-read-guard@skills-dir' }] },
    { type: 'attachment', uuid: 'ctx', timestamp: at(1), sessionId: sid, attachment: { type: 'session_context', content: 'Session-Context-Secret' } },
    hook('h0', 1, sid, { hookEvent: 'SessionStart', command: 'node .claude/skills/hb-core/hooks/session-start.mjs', stdout: JSON.stringify({ hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: 'policy' } }) }),
    assistant('a1', 10, [{ type: 'text', text: 'Implement-Message-Marker starting work' }], sid),
    assistant('a2', 35, [
      { type: 'tool_use', id: 't-read', name: 'Read', input: { file_path: path.win32.join(art, 'missing-report.md') } },
      { type: 'tool_use', id: 't-rtk', name: 'Bash', input: { command: 'git status' } },
      { type: 'tool_use', id: 't-npm', name: 'Bash', input: { command: 'npm test' } },
      { type: 'tool_use', id: 't-skill', name: 'Skill', input: { skill: 'hb-delivery:hb-delivery' } },
    ], sid),
    hook('h1', 35, sid, pre('t-read', 'node .claude/skills/hb-read-guard/hooks/guard.mjs', { permissionDecision: 'deny', permissionDecisionReason: 'Guard-Reason-Marker has 612 lines (limit 500).' })),
    hook('h2', 35, sid, pre('t-rtk', 'rtk hook claude', { permissionDecisionReason: 'RTK auto-rewrite', updatedInput: { command: 'rtk git status' } })),
    hook('h3', 35, sid, pre('t-npm', 'node scripts/local-check-hook.mjs', { permissionDecision: 'allow', permissionDecisionReason: 'local allow' })),
    user('u1', 36, [
      { type: 'tool_result', tool_use_id: 't-read', is_error: true, content: 'blocked' },
      { type: 'tool_result', tool_use_id: 't-rtk', is_error: false, content: 'Tool-Output-Marker clean tree' },
      { type: 'tool_result', tool_use_id: 't-npm', is_error: false, content: 'ok' },
      { type: 'tool_result', tool_use_id: 't-skill', is_error: false, content: 'loaded' },
    ], sid),
  ]);
  writeJsonl(path.join(f.claudeFolder(workingPath), `${S(99)}.jsonl`), [assistant('d1', 12, [{ type: 'text', text: 'Decoy-Session-Marker' }], S(99))]);
  return { id, art };
}

// A run with a 5,000-entry Archon log (one exec output per second, `Entry-0001-End` to `Entry-5000-End`) and artifacts
// whose transcript and summary files sort after others by name (DH-1473).
function bigRun(f) {
  const id = ID(5);
  const art = path.join(f.ws, 'artifacts', 'runs', id);
  writeJson(path.join(art, 'run-record.json'), { run: id, workflow: 'hornbook-task' });
  for (const name of ['a.txt', 'claude-transcript.jsonl', 'summary.md', 'z.txt']) fs.writeFileSync(path.join(art, name), `${name}\n`);
  const entries = Array.from({ length: 5000 }, (_, i) => ({ type: 'exec_output', step: 'verify', ts: at(i + 1), exit_code: 0, stdout_tail: `Entry-${String(i + 1).padStart(4, '0')}-End` }));
  writeJsonl(path.join(f.ws, 'logs', `${id}.jsonl`), [{ type: 'workflow_start', workflow_id: id, workflow_name: 'hornbook-task' }, ...entries]);
  return { id, art };
}

// DH-1739: a small installed workflow, so a run's steps that never ran are drawn as not reached.
const FLOW = ['prepare', 'implement', 'checks', 'review', 'finish'];
function installFlow(dir) {
  const lines = ['name: fixture-build', 'nodes:', ...FLOW.flatMap((id, i) => [`  - id: ${id}`, ...(i ? [`    depends_on: [${FLOW[i - 1]}]`] : []), '    bash: |', '      true'])];
  const file = path.join(dir, '.archon', 'workflows', 'hornbook', 'fixture-build', 'fixture-build.yaml');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${lines.join('\n')}\n`);
}

// A failed run (6), modelled on DH-1703: its implement diagnostic names one failing test and the command to run next,
// and its Archon log holds a multi-line heredoc command and a long one-line command.
export const HEREDOC = "cat > notes.md <<'EOF'\nHeredoc-Body-Marker line two\nline three\nEOF";
export const LONG_CALL = `node --test test/a.test.mjs ${'--test-name-pattern=Long-Call-Marker '.repeat(4)}`.trim();
function failedRun(f) {
  const id = ID(6);
  const art = path.join(f.ws, 'artifacts', 'runs', id);
  writeJson(path.join(art, 'run-record.json'), { run: id, workflow: 'fixture-build', status: 'failed', verdict: 'blocked', startedAt: at(0), completedAt: at(300),
    nodes: { prepare: 'completed', implement: 'failed' }, nodeErrors: { implement: 'the implement diagnostic blocked the run' } });
  writeJson(path.join(art, 'implement-diagnostic.json'), { ok: false, blocked: true, count: 1, checks: ['test'],
    message: 'fast lane check failed; use hb task fast-lane DH-1 --full --as <coordinator-or-po>, then hb deliver DH-1 for full route repair; '
      + 'run: checks gate: checks key 66eb\ncheck limit 9000 s\nFAIL test (npm run test:quick)\n✔ a passing test (2.1ms)\n✖ failing tests:\n\ntest at test/fetch-window.test.mjs:31:3\n✖ reads inside the window (1335.76ms)' });
  writeJsonl(path.join(f.ws, 'logs', `${id}.jsonl`), [
    { type: 'workflow_start', workflow_id: id, workflow_name: 'fixture-build' },
    { type: 'node_start', step: 'implement', ts: at(10) },
    sub(id, 'implement', 'h1', 'started', 20, HEREDOC),
    sub(id, 'implement', 'h1', 'completed', 21),
    sub(id, 'implement', 'h2', 'started', 30, LONG_CALL),
    sub(id, 'implement', 'h2', 'failed', 40),
  ]);
  return { id, art };
}

// A cancelled run (7): stopped while `implement` ran, the rest never reached. Its second problem opens with a checks key
// line, one unbreakable token wider than a 390 px phone (DH-1739 repair).
export const KEY_LINE = `checks key ${'66eb0f3a9c21'.repeat(6)}`;
function cancelledRun(f) {
  const id = ID(7);
  const art = path.join(f.ws, 'artifacts', 'runs', id);
  writeJson(path.join(art, 'run-record.json'), { run: id, workflow: 'fixture-build', status: 'cancelled', verdict: 'cancelled', startedAt: at(0), completedAt: at(120),
    nodes: { prepare: 'completed', implement: 'running' }, problems: ['Cancel-Reason-Marker: the operator cancelled the run in the console', `${KEY_LINE}\ncheck limit 9000 s`] });
  return { id, art };
}

// A paused run (8): waiting at `implement` for a coordinator decision, as hb records one.
function pausedRun(f) {
  const id = ID(8);
  const art = path.join(f.ws, 'artifacts', 'runs', id);
  writeJson(path.join(art, 'run-record.json'), { run: id, workflow: 'fixture-build', status: 'paused', verdict: 'paused', startedAt: at(0),
    nodes: { prepare: 'completed', implement: 'running' }, decisionWait: { node: 'implement', form: 'coordinator', items: ['coordinator: Decision-Item-Marker'] },
    problems: [`paused for a coordinator decision: coordinator: Decision-Item-Marker; record each answer, then continue with hb run --answer ${id} --as <you>`] });
  return { id, art };
}

// A finished run (9) whose steps all recorded their times, so its page offers the Time view (DH-1794); its steps but
// `prepare` are gates, so they are bars there and not bookkeeping marks.
function finishedRun(f) {
  const id = ID(9);
  const art = path.join(f.ws, 'artifacts', 'runs', id);
  writeJson(path.join(art, 'run-record.json'), { run: id, workflow: 'fixture-build', status: 'completed', verdict: 'passed', startedAt: at(0), completedAt: at(300),
    nodes: Object.fromEntries(FLOW.map((s) => [s, 'completed'])), stepUsage: Object.fromEntries(FLOW.map((s, i) => [s, { durationMs: (i + 1) * 10000 }])),
    gates: Object.fromEntries(FLOW.slice(1).map((s) => [s, { ok: true }])) });
  return { id, art };
}

// The page and its runs: 1 the main run, 2 an unreadable Archon log and a missing session, 3 artifacts outside the Archon
// home, 4 a workspace of another checkout, 5 a 5,000-entry log, 6 a failed, 7 a cancelled and 8 a paused run (DH-1739), 9 a finished run with step times (DH-1794). `extra` adds page options, such as a `metrics` reader.
export async function detailFixture(extra = {}) {
  const b = box('detail');
  const dir = install(snapshot('ui-detail-shop', () => setup(1)), {});
  const checkout = fs.realpathSync(dir);
  const claudeDir = path.join(b.root, 'claude');
  const f = { b, dir, checkout, claudeDir, root: b.root, ws: workspace('shop', checkout), claudeFolder: (wp) => path.join(claudeDir, 'projects', wp.replace(/[^A-Za-z0-9]/g, '-')) };
  f.main = mainRun(f);
  f.big = bigRun(f);
  installFlow(dir);
  f.failed = failedRun(f);
  f.cancelled = cancelledRun(f);
  f.paused = pausedRun(f);
  f.finished = finishedRun(f);
  // A run whose Archon log is unreadable (a folder) and whose Claude session file is missing.
  const art2 = path.join(f.ws, 'artifacts', 'runs', ID(2));
  writeJson(path.join(art2, 'run-record.json'), { run: ID(2), workflow: 'hornbook-task', workingPath: path.join(f.ws, 'worktrees', ID(2)), claudeConfig: { dir: claudeDir },
    bindings: { implement: { provider: 'claude', requestedModel: 'opus', sessions: [S(2)] }, review: { provider: 'codex', requestedModel: 'gpt-6.2-sol' } },
    steps: { implement: { provider: 'claude', model: 'opus', state: 'completed', sessionIds: [S(2)], origin: 'fresh', resumeFrom: null },
      verify: { provider: 'codex', model: 'gpt-6.1', state: 'completed', sessionIds: [], origin: 'fresh', resumeFrom: null } } });
  fs.mkdirSync(path.join(f.ws, 'logs', `${ID(2)}.jsonl`));
  // A run whose artifacts lie outside the Archon home, and one in a workspace of another checkout.
  const outside = path.join(b.root, 'elsewhere', 'artifacts', 'runs', ID(3));
  writeJson(path.join(outside, 'run-record.json'), { run: ID(3) });
  const other = workspace('other', fs.mkdtempSync(path.join(TEST_TMP, 'other-checkout-')));
  const art4 = path.join(other, 'artifacts', 'runs', ID(4));
  writeJson(path.join(art4, 'run-record.json'), { run: ID(4) });
  fs.writeFileSync(path.join(art4, 'other.txt'), 'Other-Checkout-Marker');
  const journal = [[ID(1), f.main.art], [ID(2), art2], [ID(3), outside], [ID(4), art4], [ID(5), f.big.art]].flatMap(([run, artifacts], i) => [
    { launch: `l${i}`, run, workflow: 'hornbook-task', task: 'DH-1' },
    { run, workflow: 'hornbook-task', verdict: 'passed', artifacts, at: at(700 + i), claudeConfig: { dir: claudeDir } },
  ]);
  // DH-1739: the failed, cancelled and paused runs, each with its own verdict and start.
  for (const [i, { id, art }, verdict, end] of [[5, f.failed, 'blocked', 300], [6, f.cancelled, 'cancelled', 120], [7, f.paused, 'paused', 200], [8, f.finished, 'passed', 300]]) {
    // DH-2897: a stopped run with a newer run of its task shows that run in place of its advice, so the failed one has its own.
    const task = i === 5 ? 'DH-6' : 'DH-1';
    journal.push({ launch: `l${i}`, run: id, workflow: 'fixture-build', task },
      { run: id, workflow: 'fixture-build', task, verdict, artifacts: art, at: at(end), startedAt: at(0), ...(verdict === 'paused' ? {} : { completedAt: at(end) }), claudeConfig: { dir: claudeDir } });
  }
  writeJsonl(statePath(dir, 'runs.jsonl'), journal);
  const stub = await stubArchon({ codebases: [{ id: 'cb1', name: 'o/shop', default_cwd: checkout }], version: '0.17.1' });
  const out = output();
  const signals = new EventEmitter();
  // A failed start leaves its error where pageUrl finds it and closes the stand-in console, which would keep the file from ending.
  // The page ends its start reads when it stops (DH-1285), so close waits for that end before the stub goes.
  // The page stays open across the file and the leak guard's after hook runs before this file's, so each task read is
  // its own child that ends with the read, not the page's long-lived reader (DH-1324).
  const ran = openUi([dir], optionsFor(b, out, { signals, port: stub.port, extra: { now: () => new Date(T0 + 900000), taskRead: spawnScript, ...extra } })).catch((e) => { out.failed = e; return stub.close(); });
  f.url = await pageUrl(out);
  // The leak guard's after hook runs before this file's, so the start reads must end before the tests do (DH-1285).
  await until(() => out.said.some((l) => l.startsWith('hb: ui start reads done')), 'the start reads', 60000);
  f.close = async () => { signals.emit('SIGTERM'); await ran; return stub.close(); };
  return f;
}
