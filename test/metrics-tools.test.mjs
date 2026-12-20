import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { readTranscript } from '../src/evidence.mjs';
import { formatMetrics, metricsReport, metricWindows, readMetricSources } from '../src/metrics.mjs';
import { classifyCommand, readArchonLog } from '../src/metrics-tools.mjs';

const CLI = path.resolve('bin/hb.mjs');
const CURRENT = ['--since', '2026-11-01T00:00:00Z', '--until', '2026-11-08T00:00:00Z'];
const CUR_TS = '2026-11-03T10:00:00.000Z';
const PREV_TS = '2026-10-27T10:00:00.000Z';

const ENC = (wt) => wt.replace(/[^A-Za-z0-9]/g, '-');
const writeJson = (file, value) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value));
};
const writeJsonl = (file, rows) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, rows.map((r) => (typeof r === 'string' ? r : JSON.stringify(r))).join('\n') + '\n');
};

function makeFixture(name) {
  const root = fs.mkdtempSync(path.join(TEST_TMP, `metrics-tools-${name}-`));
  const project = path.join(root, 'project');
  const workspace = path.join(root, 'workspace');
  const claudeDir = path.join(root, 'claude');
  const state = path.join(project, '.hornbook');
  fs.mkdirSync(state, { recursive: true });
  fs.mkdirSync(path.join(workspace, 'logs'), { recursive: true });
  fs.mkdirSync(path.join(claudeDir, 'projects'), { recursive: true });
  writeJson(path.join(state, 'active.json'), { release: 'hornbook-0.12.271', history: [{ release: 'hornbook-0.12.271', at: PREV_TS }] });
  const journal = path.join(state, 'runs.jsonl');
  fs.writeFileSync(journal, '');

  const append = (row) => fs.appendFileSync(journal, `${JSON.stringify(row)}\n`);
  const addRun = (id, startedAt, {
    workflow = 'hornbook-task',
    task = 'APP-1',
    workingPath = path.join(workspace, 'worktrees', id),
    steps = {},
    bindings = {},
    recordExtra = {},
    journalExtra = {},
    archonEvents = null,
    claudeSessions = {},
    extraClaudeSessions = {},
    launchTask = task,
  } = {}) => {
    const artifacts = path.join(workspace, 'artifacts', 'runs', id);
    fs.mkdirSync(artifacts, { recursive: true });
    const provenance = {
      run: id,
      workflow,
      release: 'hornbook-0.12.271',
      ...(task ? { task: workflow === 'hornbook-task' ? `Backlog task ${task}` : task, criteriaSnapshot: { id: task } } : {}),
      ...(recordExtra.provenance ?? {}),
    };
    const record = {
      run: id,
      workflow,
      verdict: 'passed',
      startedAt,
      completedAt: new Date(Date.parse(startedAt) + 60000).toISOString(),
      workingPath,
      claudeConfig: { dir: claudeDir, source: 'fixture' },
      steps,
      bindings,
      ...recordExtra,
      provenance,
    };
    writeJson(path.join(artifacts, 'run-record.json'), record);
    if (launchTask) append({ run: id, workflow, deliveryLaunch: { task: launchTask, release: 'hornbook-0.12.271' }, at: startedAt });
    append({ run: id, workflow, verdict: 'passed', release: 'hornbook-0.12.271', artifacts, at: record.completedAt, ...journalExtra });
    if (archonEvents !== null) {
      writeJsonl(path.join(workspace, 'logs', `${id}.jsonl`), archonEvents);
    }
    const folder = path.join(claudeDir, 'projects', ENC(workingPath));
    for (const [sid, rows] of Object.entries(claudeSessions)) {
      writeJsonl(path.join(folder, `${sid}.jsonl`), rows);
    }
    for (const [wt, map] of Object.entries(extraClaudeSessions)) {
      const f = path.join(claudeDir, 'projects', ENC(wt));
      for (const [sid, rows] of Object.entries(map)) {
        writeJsonl(path.join(f, `${sid}.jsonl`), rows);
      }
    }
    return { artifacts, workingPath, claudeFolder: folder, logFile: path.join(workspace, 'logs', `${id}.jsonl`) };
  };

  return { root, project, workspace, claudeDir, state, journal, append, addRun };
}

function invoke(cwd, args) {
  return spawnSync(process.execPath, [CLI, 'metrics', ...args], {
    cwd, encoding: 'utf8', env: { ...process.env }, windowsHide: true,
  });
}

function runBoth(cwd, args) {
  const jsonRes = invoke(cwd, [...args, '--json']);
  assert.equal(jsonRes.status, 0, jsonRes.stderr);
  const textRes = invoke(cwd, args);
  assert.equal(textRes.status, 0, textRes.stderr);
  return { data: JSON.parse(jsonRes.stdout), text: textRes.stdout };
}

function snapshotTree(dirs) {
  return dirs.map((dir) => fs.readdirSync(dir, { recursive: true, withFileTypes: true }).map((entry) => {
    const file = path.join(entry.parentPath, entry.name);
    if (entry.isSymbolicLink()) return [path.relative(dir, file), 'symlink', fs.readlinkSync(file)];
    return [path.relative(dir, file), entry.isFile() ? fs.readFileSync(file).toString('hex') : null];
  }).sort((a, b) => a[0].localeCompare(b[0])));
}

// Parse pipe-delimited tables out of `formatMetrics` text to verify exact text/JSON parity.
function parseSectionLines(text, project, period, sectionTitle) {
  const lines = text.split('\n');
  const pIdx = lines.indexOf(project.replaceAll('\\', '\\u{5c}'));
  assert.ok(pIdx >= 0, `project header ${project} present in text`);
  const periodPrefix = `${period} [`;
  let idx = lines.findIndex((l, i) => i > pIdx && l.startsWith(periodPrefix));
  assert.ok(idx >= 0, `period ${period} present in text`);
  let end = lines.findIndex((l, i) => i > idx && (l.startsWith('previous [') || l === ''));
  if (end < 0) end = lines.length;
  const slice = lines.slice(idx, end);
  const sIdx = slice.indexOf(sectionTitle);
  if (sIdx < 0) return [];
  const rows = [];
  for (let i = sIdx + 2; i < slice.length; i++) {
    const line = slice[i];
    if (!line.includes(' | ')) break;
    rows.push(line.split(' | '));
  }
  return rows;
}

const codexSubtask = (workflow_id, step, attemptId, taskId, status, ts, description, extra = {}) => ({
  type: 'provider_event',
  workflow_id,
  step,
  attemptId,
  ts,
  event: {
    type: 'subtask',
    ...(status === 'started' ? { taskType: 'command_execution', description } : {}),
    taskId,
    status,
    ...extra,
  },
});

const claudeAssistant = (uuid, timestamp, content, sessionId) => ({
  type: 'assistant', uuid, timestamp, ...(sessionId ? { sessionId } : {}), message: { content },
});
const claudeUser = (uuid, timestamp, content, sessionId, extra = {}) => ({
  type: 'user', uuid, timestamp, ...(sessionId ? { sessionId } : {}), message: { content }, ...extra,
});
const claudeHook = (uuid, attachment, sessionId) => ({
  type: 'attachment', uuid, ...(sessionId ? { sessionId } : {}), attachment,
});

test('AC 1: Codex command statistics deduplicate repeated terminals, keep unterminated starts and compute totals and medians', () => {
  const f = makeFixture('codex-calls');
  const SENTINEL = 'SENTINEL_CODEX_CMD_991';
  const runId = 'run-codex-1';
  f.addRun(runId, CUR_TS, {
    task: 'APP-10',
    steps: { implement: { provider: 'codex', model: 'gpt-6.2-sol', state: 'completed', sessionIds: [], origin: 'fresh', resumeFrom: null } },
    bindings: { implement: { provider: 'codex', requestedModel: 'gpt-6.2-sol', effort: 'high' } },
    archonEvents: [
      { type: 'workflow_start', workflow_id: runId, workflow_name: 'hornbook-task' },
      // Call 1: 100 ms completed
      codexSubtask(runId, 'implement', 'att-1', 'c1', 'started', '2026-11-03T10:00:01.000Z', `/bin/bash -lc "git status # ${SENTINEL}"`),
      codexSubtask(runId, 'implement', 'att-1', 'c1', 'completed', '2026-11-03T10:00:01.100Z'),
      // Call 2: 300 ms failed + repeated terminal record that must not double-count
      codexSubtask(runId, 'implement', 'att-1', 'c2', 'started', '2026-11-03T10:00:02.000Z', 'git diff --stat'),
      codexSubtask(runId, 'implement', 'att-1', 'c2', 'failed', '2026-11-03T10:00:02.300Z'),
      codexSubtask(runId, 'implement', 'att-1', 'c2', 'failed', '2026-11-03T10:00:02.900Z'),
      // Call 3: started with no terminal record
      codexSubtask(runId, 'implement', 'att-1', 'c3', 'started', '2026-11-03T10:00:03.000Z', 'git log -n 1'),
      // Additional command families + unknown command sentinel
      codexSubtask(runId, 'implement', 'att-1', 'c4', 'started', '2026-11-03T10:00:04.000Z', 'hb-rtk git status'),
      codexSubtask(runId, 'implement', 'att-1', 'c4', 'completed', '2026-11-03T10:00:04.050Z'),
      codexSubtask(runId, 'implement', 'att-1', 'c5', 'started', '2026-11-03T10:00:05.000Z', 'npm test -- test/foo.test.mjs'),
      codexSubtask(runId, 'implement', 'att-1', 'c5', 'completed', '2026-11-03T10:00:05.250Z'),
      codexSubtask(runId, 'implement', 'att-1', 'c6', 'started', '2026-11-03T10:00:06.000Z', `/opt/private/${SENTINEL}_bin --secret ${SENTINEL}`),
      codexSubtask(runId, 'implement', 'att-1', 'c6', 'completed', '2026-11-03T10:00:06.020Z'),
    ],
  });

  const before = snapshotTree([f.root]);
  const { data, text } = runBoth(f.project, CURRENT);
  assert.deepEqual(snapshotTree([f.root]), before, 'fixture store stays byte-identical');

  assert.ok(data.measures['tools.calls'], 'catalogue includes tools.calls');
  assert.ok(data.measures['tools.failures'], 'catalogue includes tools.failures');
  assert.ok(data.measures['tools.duration_ms.total'], 'catalogue includes tools.duration_ms.total');
  assert.ok(data.measures['tools.duration_ms.median'], 'catalogue includes tools.duration_ms.median');

  const cur = data.projects[0].current;
  const gitRow = cur.tools.find((r) => r.tool === 'git');
  assert.deepEqual(gitRow, {
    cohort: 'unknown',
    tool: 'git',
    calls: 3,
    failures: 1,
    outcomes: 2,
    totalMs: 400,
    medianMs: 200,
    timingSamples: 2,
    sourceCoverage: 'complete',
    outcomeCoverage: 'partial',
    timingCoverage: 'partial',
  });
  assert.equal(cur.tools.find((r) => r.tool === 'hb-rtk').calls, 1);
  assert.equal(cur.tools.find((r) => r.tool === 'npm test').calls, 1);
  assert.equal(cur.tools.find((r) => r.tool === 'shell').calls, 1);

  // Text & JSON parity on Tools table
  const textTools = parseSectionLines(text, data.projects[0].project, 'current', 'Tools');
  assert.equal(textTools.length, cur.tools.length);
  const textGit = textTools.find((cols) => cols[0] === 'git');
  assert.deepEqual(textGit, ['git', '3', '1', '2', '400', '200', '2', 'complete', 'partial', 'partial']);
  assert.equal(text.includes(SENTINEL), false);
  assert.equal(JSON.stringify(data).includes(SENTINEL), false);

  // Direct unit check on classifyCommand for hb forms
  assert.equal(classifyCommand('node "$HB_CLI" task status APP-1'), 'hb');
  assert.equal(classifyCommand('cd /tmp && FOO=1 hb-rtk npm test'), 'hb-rtk');
  assert.equal(classifyCommand('npm run test:quick'), 'npm test');
});

test('AC 2: Resumed Claude step removes copied records and attributes only its own Read and matched tool_result', () => {
  const f = makeFixture('claude-resume');
  const SENTINEL_IN = 'SENTINEL_CLAUDE_INPUT_441';
  const SENTINEL_OUT = 'SENTINEL_CLAUDE_OUTPUT_442';
  const SID_IMPL = 'SID_SENTINEL_IMPL_101';
  const SID_FIX = 'SID_SENTINEL_FIX_102';
  const implRows = [
    claudeAssistant('u-a1', '2026-11-03T10:01:00.000Z', [
      { type: 'tool_use', id: 't-impl-1', name: 'Read', input: { file_path: `/secret/${SENTINEL_IN}.js` } },
      { type: 'tool_use', id: 't-impl-2', name: 'Bash', input: { command: `git status # ${SENTINEL_IN}` } },
    ], SID_IMPL),
    claudeUser('u-r1', '2026-11-03T10:01:00.120Z', [
      { type: 'tool_result', tool_use_id: 't-impl-1', is_error: false, content: SENTINEL_OUT },
      { type: 'tool_result', tool_use_id: 't-impl-2', is_error: true, content: SENTINEL_OUT },
    ], SID_IMPL),
  ];
  const fixRows = [
    // Copied records from implement (same uuids + copied tool_use and copied tool_result in mixed rows)
    ...implRows.map((r) => ({ ...r, sessionId: SID_FIX })),
    claudeAssistant('u-fix-mix', '2026-11-03T10:02:00.000Z', [
      { type: 'tool_use', id: 't-impl-1', name: 'Read', input: { file_path: 'copied.js' } },
      { type: 'tool_use', id: 't-fix-own', name: 'Read', input: { file_path: `/work/${SENTINEL_IN}.mjs` } },
    ], SID_FIX),
    claudeUser('u-fix-res', '2026-11-03T10:02:00.080Z', [
      { type: 'tool_result', tool_use_id: 't-impl-2', is_error: true, content: 'copied result' },
      { type: 'tool_result', tool_use_id: 't-fix-own', is_error: false, content: SENTINEL_OUT },
    ], SID_FIX),
  ];

  f.addRun('run-claude-resume', CUR_TS, {
    task: 'APP-20',
    steps: {
      implement: { provider: 'claude', model: 'sonnet', state: 'completed', sessionIds: [SID_IMPL], origin: 'fresh', resumeFrom: null },
      'fix-r1': { provider: 'claude', model: 'sonnet', state: 'completed', sessionIds: [SID_FIX], origin: 'resumed', resumeFrom: 'implement' },
    },
    bindings: {
      implement: { provider: 'claude', requestedModel: 'sonnet', effort: 'medium' },
      'fix-r1': { provider: 'claude', requestedModel: 'sonnet', effort: 'medium' },
    },
    claudeSessions: { [SID_IMPL]: implRows, [SID_FIX]: fixRows },
  });

  const before = snapshotTree([f.root]);
  const { data, text } = runBoth(f.project, CURRENT);
  assert.deepEqual(snapshotTree([f.root]), before);

  const cur = data.projects[0].current;
  const fixStep = cur.rollups.steps.find((r) => r.step === 'fix-r1');
  assert.equal(fixStep.calls, 1);
  assert.equal(fixStep.failures, 0);
  assert.equal(fixStep.outcomes, 1);
  assert.equal(fixStep.totalMs, 80);
  assert.equal(fixStep.medianMs, 80);

  const fixTools = cur.rollups.stepTools.filter((r) => r.step === 'fix-r1');
  assert.deepEqual(fixTools.map((r) => [r.tool, r.calls, r.failures, r.outcomes, r.totalMs]), [
    ['Read', 1, 0, 1, 80],
  ]);
  const implTools = cur.rollups.stepTools.filter((r) => r.step === 'implement');
  assert.deepEqual(implTools.map((r) => [r.tool, r.calls, r.failures, r.outcomes, r.totalMs]), [
    ['Read', 1, 0, 1, 120],
    ['git', 1, 1, 1, 120],
  ]);

  // Text/JSON parity + sentinel & session ID omission
  const textStepTools = parseSectionLines(text, data.projects[0].project, 'current', 'Tool rollups (step tools)');
  assert.equal(textStepTools.length, cur.rollups.stepTools.length);
  assert.ok(textStepTools.some((cols) => cols[1] === 'fix-r1' && cols[5] === 'Read' && cols[6] === '1'));
  for (const forbidden of [SENTINEL_IN, SENTINEL_OUT, SID_IMPL, SID_FIX]) {
    assert.equal(text.includes(forbidden), false, `text must omit ${forbidden}`);
    assert.equal(JSON.stringify(data).includes(forbidden), false, `JSON must omit ${forbidden}`);
  }

  // Cross-run resume removes prior run's copied records using its own workingPath transcript folder
  const fCross = makeFixture('claude-cross-resume');
  const priorWt = path.join(fCross.workspace, 'worktrees', 'prior-run');
  const priorRows = [
    claudeAssistant('p-a1', '2026-11-03T09:00:00.000Z', [
      { type: 'tool_use', id: 'p-t1', name: 'Bash', input: { command: 'git status' } },
    ], 'prior-s1'),
    claudeUser('p-u1', '2026-11-03T09:00:00.050Z', [
      { type: 'tool_result', tool_use_id: 'p-t1', is_error: false, content: 'ok' },
    ], 'prior-s1'),
  ];
  const rerunRows = [
    ...priorRows.map((r) => ({ ...r, sessionId: 'rerun-s1' })),
    claudeAssistant('n-a1', '2026-11-03T10:00:00.000Z', [
      { type: 'tool_use', id: 'n-t1', name: 'Read', input: { file_path: 'a.mjs' } },
    ], 'rerun-s1'),
    claudeUser('n-u1', '2026-11-03T10:00:00.040Z', [
      { type: 'tool_result', tool_use_id: 'n-t1', is_error: false, content: 'ok' },
    ], 'rerun-s1'),
  ];
  fCross.addRun('run-cross', CUR_TS, {
    task: 'APP-21',
    steps: { implement: { provider: 'claude', model: 'sonnet', state: 'completed', sessionIds: ['rerun-s1'], origin: 'fresh', resumeFrom: null } },
    bindings: { implement: { provider: 'claude', requestedModel: 'sonnet', effort: 'high' } },
    recordExtra: { recovery: { action: 'resume', source: { run: 'prior-run', sessionIds: ['prior-s1'], workingPath: priorWt } } },
    claudeSessions: { 'rerun-s1': rerunRows },
    extraClaudeSessions: { [priorWt]: { 'prior-s1': priorRows } },
  });
  const crossRes = runBoth(fCross.project, CURRENT);
  const crossTools = crossRes.data.projects[0].current.rollups.stepTools;
  assert.deepEqual(crossTools.map((r) => [r.step, r.tool, r.calls, r.totalMs]), [['implement', 'Read', 1, 40]]);
});

test('AC 3: Observed harness components record lifecycle, outcomes, safe block reasons, plugin attribution and load coverage', () => {
  const f = makeFixture('components');
  const REASON_SENTINEL = 'SENTINEL_HOOK_REASON_777';
  const PROMPT_SENTINEL = 'SENTINEL_PROMPT_MENTION_888';
  const SID_COMP = 'SID_COMP_1';
  const SID_NOLOAD = 'SID_NOLOAD_2';

  // Step 1: full component evidence including init/skill_listing load telemetry
  const compRows = [
    {
      type: 'system', subtype: 'init', uuid: 'sys-1', sessionId: SID_COMP,
      plugins: [{ source: 'hb-read-guard@skills-dir' }, { source: 'hb-delivery@skills-dir' }],
      skills: ['hb-delivery:hb-delivery'],
    },
    claudeHook('h-policy', {
      type: 'hook_success', hookEvent: 'SessionStart', command: 'node .claude/skills/hb-core/hooks/session-start.mjs',
      stdout: JSON.stringify({ hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: `# Effective harness policy ${REASON_SENTINEL}` } }),
      durationMs: 12,
    }, SID_COMP),
    claudeHook('h-ponytail', {
      type: 'hook_success', hookEvent: 'SessionStart', command: 'node .claude/skills/hb-ponytail/hooks/ponytail-activate.js',
      stdout: `# Ponytail\nYou are a lazy senior developer ${REASON_SENTINEL}`,
      durationMs: 8,
    }, SID_COMP),
    claudeAssistant('a-1', '2026-11-03T10:05:00.000Z', [
      { type: 'tool_use', id: 't-read', name: 'Read', input: { file_path: `/tmp/${REASON_SENTINEL}.txt` } },
      { type: 'tool_use', id: 't-bash-rtk', name: 'Bash', input: { command: 'git status' } },
      { type: 'tool_use', id: 't-bash-proj', name: 'Bash', input: { command: 'npm test' } },
      { type: 'tool_use', id: 't-skill', name: 'Skill', input: { skill: 'hb-delivery:hb-delivery' } },
    ], SID_COMP),
    // Read guard block with read-limit category + sentinel in reason text
    claudeHook('h-rg', {
      type: 'hook_success', hookEvent: 'PreToolUse', toolUseID: 't-read',
      command: 'node .claude/skills/hb-read-guard/hooks/guard.mjs',
      stdout: JSON.stringify({
        hookSpecificOutput: {
          hookEventName: 'PreToolUse',
          permissionDecision: 'deny',
          permissionDecisionReason: `/tmp/${REASON_SENTINEL}.txt has 612 lines (limit 500). Read a range with offset and limit or search with Grep.`,
        },
      }),
      durationMs: 5,
    }, SID_COMP),
    // RTK rewrite
    claudeHook('h-rtk', {
      type: 'hook_success', hookEvent: 'PreToolUse', toolUseID: 't-bash-rtk',
      command: 'rtk hook claude',
      stdout: JSON.stringify({
        hookSpecificOutput: {
          permissionDecisionReason: `RTK auto-rewrite ${REASON_SENTINEL}`,
          updatedInput: { command: 'rtk git status' },
        },
      }),
      durationMs: 4,
    }, SID_COMP),
    // Evidenced project hook allowance with sentinel in reason text
    claudeHook('h-proj', {
      type: 'hook_success', hookEvent: 'PreToolUse', toolUseID: 't-bash-proj',
      command: 'node scripts/local-check-hook.mjs',
      stdout: JSON.stringify({
        hookSpecificOutput: {
          hookEventName: 'PreToolUse',
          permissionDecision: 'allow',
          permissionDecisionReason: `local allow ${REASON_SENTINEL}`,
        },
      }),
      durationMs: 6,
    }, SID_COMP),
    claudeUser('u-res', '2026-11-03T10:05:00.200Z', [
      { type: 'tool_result', tool_use_id: 't-read', is_error: true, content: REASON_SENTINEL },
      { type: 'tool_result', tool_use_id: 't-bash-rtk', is_error: false, content: 'ok' },
      { type: 'tool_result', tool_use_id: 't-bash-proj', is_error: false, content: 'ok' },
      { type: 'tool_result', tool_use_id: 't-skill', is_error: false, content: 'ok' },
    ], SID_COMP),
  ];

  // Step 2: prompt mentions only (no hooks, no skill calls, no init/skill_listing -> load coverage unavailable, no invented uses!)
  const mentionOnlyRows = [
    { type: 'user', uuid: 'm-1', sessionId: SID_NOLOAD, message: { content: [{ type: 'text', text: `Use ponytail and hb-testing ${PROMPT_SENTINEL}` }] } },
    claudeAssistant('m-2', '2026-11-03T10:06:00.000Z', [{ type: 'text', text: 'Done without calling tools.' }], SID_NOLOAD),
  ];

  f.addRun('run-components', CUR_TS, {
    task: 'APP-30',
    steps: {
      implement: { provider: 'claude', model: 'sonnet', state: 'completed', sessionIds: [SID_COMP], origin: 'fresh', resumeFrom: null },
      'review-r1': { provider: 'claude', model: 'opus', state: 'completed', sessionIds: [SID_NOLOAD], origin: 'fresh', resumeFrom: null },
    },
    bindings: {
      implement: { provider: 'claude', requestedModel: 'sonnet', effort: 'high' },
      'review-r1': { provider: 'claude', requestedModel: 'opus', effort: 'high' },
    },
    claudeSessions: { [SID_COMP]: compRows, [SID_NOLOAD]: mentionOnlyRows },
  });

  const before = snapshotTree([f.root]);
  const { data, text } = runBoth(f.project, CURRENT);
  assert.deepEqual(snapshotTree([f.root]), before);

  const cur = data.projects[0].current;
  const comp = (kind, component) => cur.components.find((r) => r.kind === kind && r.component === component);

  const rg = comp('hook', 'read-guard');
  assert.equal(rg.firings, 1);
  assert.equal(rg.blocks, 1);
  assert.deepEqual(rg.blockReasons, { 'read-limit': 1 });
  assert.equal(rg.plugin, 'hb-read-guard');
  assert.equal(rg.totalMs, 5);

  const rtk = comp('hook', 'rtk');
  assert.equal(rtk.firings, 1);
  assert.equal(rtk.rewrites, 1);
  assert.equal(rtk.totalMs, 4);

  const proj = comp('hook', 'project-hook');
  assert.equal(proj.firings, 1);
  assert.equal(proj.allowances, 1);
  assert.equal(proj.blocks, 0);

  assert.equal(comp('hook', 'policy').firings, 1);
  assert.equal(comp('hook', 'ponytail').firings, 1);

  const skill = comp('skill', 'hb-delivery:hb-delivery');
  assert.equal(skill.loads, 1);
  assert.equal(skill.uses, 1);
  assert.equal(skill.plugin, 'hb-delivery');
  assert.equal(skill.loadCoverage, 'complete');

  const deliveryPlugin = comp('plugin', 'hb-delivery');
  assert.equal(deliveryPlugin.loads, 1);
  assert.equal(deliveryPlugin.uses, 1);

  // Plugin uses also attributed from hooks
  assert.equal(comp('plugin', 'hb-read-guard').uses, 1);
  assert.equal(comp('plugin', 'hb-read-guard').loads, 1);
  assert.equal(comp('plugin', 'hb-core').uses, 1);
  assert.equal(comp('plugin', 'hb-ponytail').uses, 1);

  // Prompt mention of hb-testing must NOT create a row
  assert.equal(comp('skill', 'hb-testing'), undefined);

  // Component load coverage distinguishes covered implement step from uncovered review-r1 step
  const implCov = cur.evidenceCoverage.find((r) => r.step === 'implement');
  const revCov = cur.evidenceCoverage.find((r) => r.step === 'review-r1');
  assert.deepEqual(implCov.componentLoadCoverage, { skills: 'complete', plugins: 'complete' });
  assert.deepEqual(revCov.componentLoadCoverage, { skills: 'unavailable', plugins: 'unavailable' });
  assert.deepEqual(data.projects[0].coverage.evidence.componentLoads, { skills: 'partial', plugins: 'partial' });

  // Text & JSON parity on Harness components table
  const textComp = parseSectionLines(text, data.projects[0].project, 'current', 'Harness components');
  assert.equal(textComp.length, cur.components.length);
  assert.ok(textComp.some((cols) => cols[0] === 'hook' && cols[1] === 'read-guard' && cols[8] === 'read-limit=1'));

  for (const forbidden of [REASON_SENTINEL, PROMPT_SENTINEL, SID_COMP, SID_NOLOAD]) {
    assert.equal(text.includes(forbidden), false, `text must omit ${forbidden}`);
    assert.equal(JSON.stringify(data).includes(forbidden), false, `JSON must omit ${forbidden}`);
  }
});

test('B1: session-hook firings are unavailable without a retained record, so firings coverage is partial', () => {
  const fireRow = (data) => data.projects[0].current.rows.find((r) => r.measureId === 'components.firings');
  const stepCov = (data) => data.projects[0].current.evidenceCoverage[0].componentFiringCoverage;

  // A real-shaped Claude step retains PreToolUse attachments only: no SessionStart record exists,
  // so policy and Ponytail firings cannot be reported as an observed absence.
  const claudeF = makeFixture('b1-claude');
  const SID = 'SID_B1_CLAUDE';
  claudeF.addRun('run-b1-claude', CUR_TS, {
    task: 'APP-81',
    steps: { implement: { provider: 'claude', model: 'sonnet', state: 'completed', sessionIds: [SID], origin: 'fresh', resumeFrom: null } },
    bindings: { implement: { provider: 'claude', requestedModel: 'sonnet', effort: 'high' } },
    claudeSessions: {
      [SID]: [
        claudeAssistant('c-a1', '2026-11-03T10:00:01.000Z', [
          { type: 'tool_use', id: 'c-t1', name: 'Bash', input: { command: 'git status' } },
        ], SID),
        claudeHook('c-h1', {
          type: 'hook_success', hookEvent: 'PreToolUse', toolUseID: 'c-t1', command: 'rtk hook claude',
          stdout: JSON.stringify({ hookSpecificOutput: { permissionDecisionReason: 'RTK auto-rewrite', updatedInput: { command: 'rtk git status' } } }),
        }, SID),
        claudeUser('c-u1', '2026-11-03T10:00:01.050Z', [
          { type: 'tool_result', tool_use_id: 'c-t1', is_error: false, content: 'ok' },
        ], SID),
      ],
    },
  });
  const claude = runBoth(claudeF.project, CURRENT).data;
  assert.deepEqual(stepCov(claude), { preTool: 'complete', session: 'unavailable' });
  assert.equal(fireRow(claude).value, 1);
  assert.equal(fireRow(claude).sourceCoverage, 'partial');
  assert.equal(fireRow(claude).eligibleCount, null);

  // The same rule for a Codex step read from Archon's PreToolUse hook events.
  const archonF = makeFixture('b1-archon');
  archonF.addRun('run-b1-archon', CUR_TS, {
    task: 'APP-82',
    steps: { implement: { provider: 'codex', model: 'gpt-6.2-sol', state: 'completed', sessionIds: [], origin: 'fresh', resumeFrom: null } },
    bindings: { implement: { provider: 'codex', requestedModel: 'gpt-6.2-sol', effort: 'high' } },
    archonEvents: [
      { type: 'workflow_start', workflow_id: 'run-b1-archon', workflow_name: 'hornbook-task' },
      { type: 'provider_event', workflow_id: 'run-b1-archon', step: 'implement', attemptId: 'a1', ts: '2026-11-03T10:00:01.000Z',
        event: { type: 'hook', hookId: 'hk1', hookEvent: 'PreToolUse', command: 'rtk hook claude', status: 'succeeded' } },
    ],
  });
  const archon = runBoth(archonF.project, CURRENT).data;
  assert.deepEqual(stepCov(archon), { preTool: 'complete', session: 'unavailable' });
  assert.equal(fireRow(archon).value, 1);
  assert.equal(fireRow(archon).sourceCoverage, 'partial');
  // A terminal-only hook record proves no start: no 0 ms sample is invented.
  const rtkRow = archon.projects[0].current.components.find((r) => r.component === 'rtk');
  assert.equal(rtkRow.totalMs, null);
  assert.equal(rtkRow.timingSamples, 0);

  // A retained SessionStart record establishes the firing, so the same measure is complete.
  const sessionF = makeFixture('b1-session');
  const S2 = 'SID_B1_SESSION';
  sessionF.addRun('run-b1-session', CUR_TS, {
    task: 'APP-83',
    steps: { implement: { provider: 'claude', model: 'sonnet', state: 'completed', sessionIds: [S2], origin: 'fresh', resumeFrom: null } },
    bindings: { implement: { provider: 'claude', requestedModel: 'sonnet', effort: 'high' } },
    claudeSessions: {
      [S2]: [
        claudeHook('s-h1', {
          type: 'hook_success', hookEvent: 'SessionStart', command: 'node .claude/skills/hb-core/hooks/session-start.mjs',
          stdout: JSON.stringify({ hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: '# Effective harness policy' } }),
        }, S2),
      ],
    },
  });
  const session = runBoth(sessionF.project, CURRENT).data;
  assert.deepEqual(stepCov(session), { preTool: 'complete', session: 'complete' });
  assert.equal(fireRow(session).value, 1);
  assert.equal(fireRow(session).sourceCoverage, 'complete');
});

test('AC 4: Period attribution separates current and previous windows, steps, bindings, tasks and shared run IDs across checkouts', () => {
  const a = makeFixture('periods-a');
  const b = makeFixture('periods-b');
  const SHARED_RUN = 'shared-run-42';

  // Checkout A: previous period APP-1 Codex step (1 call, 100 ms)
  a.addRun('prev-run-1', PREV_TS, {
    task: 'APP-1',
    steps: { implement: { provider: 'codex', model: 'gpt-6.2-sol', state: 'completed', sessionIds: [], origin: 'fresh', resumeFrom: null } },
    bindings: { implement: { provider: 'codex', requestedModel: 'gpt-6.2-sol', effort: 'high' } },
    archonEvents: [
      { type: 'workflow_start', workflow_id: 'prev-run-1', workflow_name: 'hornbook-task' },
      codexSubtask('prev-run-1', 'implement', 'p1', 'pc1', 'started', '2026-10-27T10:00:01.000Z', 'git status'),
      codexSubtask('prev-run-1', 'implement', 'p1', 'pc1', 'completed', '2026-10-27T10:00:01.100Z'),
    ],
  });

  // Checkout A: current period APP-1 with Codex step (2 calls: 200 ms, 900 ms) and Claude step (1 call: 50 ms)
  a.addRun(SHARED_RUN, CUR_TS, {
    task: 'APP-1',
    steps: {
      implement: { provider: 'codex', model: 'gpt-6.2-sol', state: 'completed', sessionIds: [], origin: 'fresh', resumeFrom: null },
      'review-r1': { provider: 'claude', model: 'opus', state: 'completed', sessionIds: ['rev-s1'], origin: 'fresh', resumeFrom: null },
    },
    bindings: {
      implement: { provider: 'codex', requestedModel: 'gpt-6.2-sol', effort: 'high' },
      'review-r1': { provider: 'claude', requestedModel: 'opus', effort: 'medium' },
    },
    archonEvents: [
      { type: 'workflow_start', workflow_id: SHARED_RUN, workflow_name: 'hornbook-task' },
      codexSubtask(SHARED_RUN, 'implement', 'a1', 'ac1', 'started', '2026-11-03T10:00:01.000Z', 'git status'),
      codexSubtask(SHARED_RUN, 'implement', 'a1', 'ac1', 'completed', '2026-11-03T10:00:01.200Z'),
      codexSubtask(SHARED_RUN, 'implement', 'a1', 'ac2', 'started', '2026-11-03T10:00:02.000Z', 'npm test'),
      codexSubtask(SHARED_RUN, 'implement', 'a1', 'ac2', 'completed', '2026-11-03T10:00:02.900Z'),
    ],
    claudeSessions: {
      'rev-s1': [
        claudeAssistant('ra1', '2026-11-03T10:01:00.000Z', [{ type: 'tool_use', id: 'rt1', name: 'Read', input: { file_path: 'a.js' } }], 'rev-s1'),
        claudeUser('ru1', '2026-11-03T10:01:00.050Z', [{ type: 'tool_result', tool_use_id: 'rt1', is_error: false, content: 'ok' }], 'rev-s1'),
      ],
    },
  });

  // Checkout A: custom workflow with free-form message must go to unattributed task bucket (null)
  a.addRun('custom-run-1', '2026-11-04T10:00:00.000Z', {
    workflow: 'custom-check',
    task: null,
    launchTask: null,
    recordExtra: { provenance: { run: 'custom-run-1', workflow: 'custom-check', task: 'free-form message APP-999' } },
    steps: { check: { provider: 'codex', model: 'gpt-6.2-sol', state: 'completed', sessionIds: [], origin: 'fresh', resumeFrom: null } },
    bindings: { check: { provider: 'codex', requestedModel: 'gpt-6.2-sol', effort: 'low' } },
    archonEvents: [
      { type: 'workflow_start', workflow_id: 'custom-run-1', workflow_name: 'custom-check' },
      codexSubtask('custom-run-1', 'check', 'x1', 'xc1', 'started', '2026-11-04T10:00:01.000Z', 'hb doctor'),
      codexSubtask('custom-run-1', 'check', 'x1', 'xc1', 'completed', '2026-11-04T10:00:01.100Z'),
    ],
  });

  // Checkout B: same run ID `shared-run-42` in its own checkout with 1 separate current call
  b.addRun(SHARED_RUN, CUR_TS, {
    task: 'BETA-7',
    steps: { implement: { provider: 'codex', model: 'gpt-6.2-sol', state: 'completed', sessionIds: [], origin: 'fresh', resumeFrom: null } },
    bindings: { implement: { provider: 'codex', requestedModel: 'gpt-6.2-sol', effort: 'high' } },
    archonEvents: [
      { type: 'workflow_start', workflow_id: SHARED_RUN, workflow_name: 'hornbook-task' },
      codexSubtask(SHARED_RUN, 'implement', 'b1', 'bc1', 'started', '2026-11-03T10:00:01.000Z', 'git diff'),
      codexSubtask(SHARED_RUN, 'implement', 'b1', 'bc1', 'completed', '2026-11-03T10:00:01.150Z'),
    ],
  });

  const before = snapshotTree([a.root, b.root]);
  const { data, text } = runBoth(TEST_TMP, [...CURRENT, '--by', 'day', '--project', a.project, '--project', b.project]);
  assert.deepEqual(snapshotTree([a.root, b.root]), before);

  assert.equal(data.projects.length, 2);
  const [pa, pb] = data.projects;

  // Checkout A current: APP-1 Codex step = 2 calls, Claude step = 1 call, APP-1 task = 3 calls, direct median of [50, 200, 900] = 200
  const aCurSteps = pa.current.rollups.steps;
  const aCurCodex = aCurSteps.find((r) => r.step === 'implement' && r.provider === 'codex');
  const aCurClaude = aCurSteps.find((r) => r.step === 'review-r1' && r.provider === 'claude');
  assert.equal(aCurCodex.calls, 2);
  assert.equal(aCurCodex.model, 'gpt-6.2-sol');
  assert.equal(aCurCodex.effort, 'high');
  assert.equal(aCurClaude.calls, 1);
  assert.equal(aCurClaude.model, 'opus');
  assert.equal(aCurClaude.effort, 'medium');

  const aCurApp1 = pa.current.rollups.tasks.find((r) => r.task === 'APP-1');
  assert.equal(aCurApp1.calls, 3);
  assert.equal(aCurApp1.medianMs, 200, 'median aggregates raw timing samples [50, 200, 900] directly');
  const aCurUnattr = pa.current.rollups.tasks.find((r) => r.task === null);
  assert.equal(aCurUnattr.calls, 1, 'custom workflow free-form message stays unattributed');

  // Checkout A previous: APP-1 Codex step = 1 call
  const aPrevCodex = pa.previous.rollups.steps.find((r) => r.step === 'implement' && r.provider === 'codex');
  assert.equal(aPrevCodex.calls, 1);
  assert.equal(pa.previous.rollups.tasks.find((r) => r.task === 'APP-1').calls, 1);

  // Checkout A bindings rollup separates effort/model/provider
  assert.equal(pa.current.rollups.bindings.find((r) => r.provider === 'codex' && r.effort === 'high').calls, 2);
  assert.equal(pa.current.rollups.bindings.find((r) => r.provider === 'claude' && r.effort === 'medium').calls, 1);

  // Checkout B current: shared run ID has 1 separate call
  assert.equal(pb.current.rollups.runs.find((r) => r.run === SHARED_RUN).calls, 1);
  assert.equal(pb.current.rollups.tasks.find((r) => r.task === 'BETA-7').calls, 1);
  assert.equal(pb.current.rollups.steps.find((r) => r.step === 'implement').calls, 1);

  // Text parity checks
  const textASteps = parseSectionLines(text, pa.project, 'current', 'Tool rollups (steps)');
  assert.equal(textASteps.length, aCurSteps.length);
  const textBRuns = parseSectionLines(text, pb.project, 'current', 'Tool rollups (runs)');
  assert.deepEqual(textBRuns[0].slice(0, 4), [SHARED_RUN, 'hornbook-task', 'BETA-7', '1']);
  assert.equal(text.includes('APP-999'), false, 'free-form custom message never becomes a task label');
});

test('AC 5 & DoD 1: Coverage distinguishes zero calls, missing source, partial subtotal, incomplete resume source and mismatched/escaping sources', () => {
  const f = makeFixture('coverage');
  const ESCAPE_SENTINEL = 'SENTINEL_OUTSIDE_SECRET_555';
  const outsideFile = path.join(f.root, 'outside-secret.jsonl');
  writeJsonl(outsideFile, [
    { type: 'workflow_start', workflow_id: 'run-escape', workflow_name: 'hornbook-task' },
    codexSubtask('run-escape', 'implement', 'e1', 'ec1', 'started', '2026-11-03T10:00:01.000Z', `git status # ${ESCAPE_SENTINEL}`),
    codexSubtask('run-escape', 'implement', 'e1', 'ec1', 'completed', '2026-11-03T10:00:01.050Z'),
  ]);

  // 1. Covered step with zero calls
  f.addRun('run-zero', CUR_TS, {
    task: 'APP-51',
    steps: { implement: { provider: 'codex', model: 'gpt-6.2-sol', state: 'completed', sessionIds: [], origin: 'fresh', resumeFrom: null } },
    bindings: { implement: { provider: 'codex', requestedModel: 'gpt-6.2-sol', effort: 'high' } },
    archonEvents: [
      { type: 'workflow_start', workflow_id: 'run-zero', workflow_name: 'hornbook-task' },
      { type: 'node_start', workflow_id: 'run-zero', step: 'implement', ts: '2026-11-03T10:00:00.000Z' },
      { type: 'node_complete', workflow_id: 'run-zero', step: 'implement', ts: '2026-11-03T10:00:05.000Z' },
    ],
  });

  // 2. Missing source with unavailable calls
  f.addRun('run-missing', CUR_TS, {
    task: 'APP-52',
    steps: { implement: { provider: 'codex', model: 'gpt-6.2-sol', state: 'completed', sessionIds: [], origin: 'fresh', resumeFrom: null } },
    bindings: { implement: { provider: 'codex', requestedModel: 'gpt-6.2-sol', effort: 'high' } },
    archonEvents: null,
  });

  // 3. Partially readable source (valid call + malformed JSONL line) + multi-session partial Claude step + incomplete resume source
  f.addRun('run-partial', CUR_TS, {
    task: 'APP-53',
    steps: {
      implement: { provider: 'codex', model: 'gpt-6.2-sol', state: 'completed', sessionIds: [], origin: 'fresh', resumeFrom: null },
      'review-r1': { provider: 'claude', model: 'sonnet', state: 'completed', sessionIds: ['part-s1', 'part-s2-missing'], origin: 'fresh', resumeFrom: null },
      'fix-r1': { provider: 'claude', model: 'sonnet', state: 'completed', sessionIds: ['bad-src-s'], origin: 'fresh', resumeFrom: null },
      'fix-r2': { provider: 'claude', model: 'sonnet', state: 'completed', sessionIds: ['resumed-s'], origin: 'resumed', resumeFrom: 'fix-r1' },
    },
    bindings: {
      implement: { provider: 'codex', requestedModel: 'gpt-6.2-sol', effort: 'high' },
      'review-r1': { provider: 'claude', requestedModel: 'sonnet', effort: 'medium' },
      'fix-r1': { provider: 'claude', requestedModel: 'sonnet', effort: 'medium' },
      'fix-r2': { provider: 'claude', requestedModel: 'sonnet', effort: 'medium' },
    },
    archonEvents: [
      { type: 'workflow_start', workflow_id: 'run-partial', workflow_name: 'hornbook-task' },
      codexSubtask('run-partial', 'implement', 'p1', 'c1', 'started', '2026-11-03T10:00:01.000Z', 'git status'),
      codexSubtask('run-partial', 'implement', 'p1', 'c1', 'completed', '2026-11-03T10:00:01.040Z'),
      '{truncated-json-line',
    ],
    claudeSessions: {
      'part-s1': [
        claudeAssistant('pa1', '2026-11-03T10:01:00.000Z', [{ type: 'tool_use', id: 'pt1', name: 'Read', input: { file_path: 'x.js' } }], 'part-s1'),
        claudeUser('pu1', '2026-11-03T10:01:00.025Z', [{ type: 'tool_result', tool_use_id: 'pt1', is_error: false, content: 'ok' }], 'part-s1'),
      ],
      'bad-src-s': [
        claudeAssistant('bs1', '2026-11-03T10:02:00.000Z', [{ type: 'tool_use', id: 'bt1', name: 'Read', input: { file_path: 'y.js' } }], 'bad-src-s'),
        '{malformed-source-line',
      ],
      'resumed-s': [
        claudeAssistant('bs1', '2026-11-03T10:02:00.000Z', [{ type: 'tool_use', id: 'bt1', name: 'Read', input: { file_path: 'y.js' } }], 'resumed-s'),
        claudeAssistant('rs1', '2026-11-03T10:03:00.000Z', [{ type: 'tool_use', id: 'rt1', name: 'Edit', input: { file_path: 'y.js' } }], 'resumed-s'),
      ],
    },
  });

  // 4. Mismatched sources: symlink escaping workspace logs root + wrong workflow_id + escaping Claude sessionId
  const esc = f.addRun('run-escape', CUR_TS, {
    task: 'APP-54',
    steps: {
      implement: { provider: 'codex', model: 'gpt-6.2-sol', state: 'completed', sessionIds: [], origin: 'fresh', resumeFrom: null },
      'review-r1': { provider: 'claude', model: 'sonnet', state: 'completed', sessionIds: ['../outside-secret'], origin: 'fresh', resumeFrom: null },
    },
    bindings: {
      implement: { provider: 'codex', requestedModel: 'gpt-6.2-sol', effort: 'high' },
      'review-r1': { provider: 'claude', requestedModel: 'sonnet', effort: 'medium' },
    },
    archonEvents: null,
  });
  fs.symlinkSync(outsideFile, esc.logFile);

  f.addRun('run-wrong-id', CUR_TS, {
    task: 'APP-55',
    steps: {
      implement: { provider: 'codex', model: 'gpt-6.2-sol', state: 'completed', sessionIds: [], origin: 'fresh', resumeFrom: null },
      'review-r1': { provider: 'claude', model: 'sonnet', state: 'completed', sessionIds: ['wrong-sid'], origin: 'fresh', resumeFrom: null },
    },
    bindings: {
      implement: { provider: 'codex', requestedModel: 'gpt-6.2-sol', effort: 'high' },
      'review-r1': { provider: 'claude', requestedModel: 'sonnet', effort: 'medium' },
    },
    archonEvents: [
      { type: 'workflow_start', workflow_id: 'different-run-id', workflow_name: 'hornbook-task' },
    ],
    claudeSessions: {
      'wrong-sid': [
        claudeAssistant('ws1', '2026-11-03T10:00:00.000Z', [{ type: 'tool_use', id: 'wt1', name: 'Read', input: {} }], 'some-other-session'),
      ],
    },
  });

  const before = snapshotTree([f.root]);
  const { data, text } = runBoth(f.project, CURRENT);
  assert.deepEqual(snapshotTree([f.root]), before);

  const cov = data.projects[0].current.evidenceCoverage;
  const findCov = (run, step) => cov.find((r) => r.run === run && r.step === step);

  // Covered zero calls
  const zero = findCov('run-zero', 'implement');
  assert.equal(zero.sourceStatus, 'complete');
  assert.equal(zero.sourceCoverage, 'complete');
  assert.equal(zero.calls, 0);

  // Missing source
  const missing = findCov('run-missing', 'implement');
  assert.equal(missing.sourceStatus, 'missing');
  assert.equal(missing.sourceCoverage, 'unavailable');
  assert.equal(missing.calls, null);

  // Partially readable Archon log -> observed subtotal 1
  const partCodex = findCov('run-partial', 'implement');
  assert.equal(partCodex.sourceStatus, 'partial');
  assert.equal(partCodex.sourceCoverage, 'partial');
  assert.equal(partCodex.calls, 1);
  assert.equal(partCodex.skippedLines, 1);

  // Partially readable multi-session fresh Claude step -> observed subtotal 1
  const partClaude = findCov('run-partial', 'review-r1');
  assert.equal(partClaude.sourceStatus, 'partial');
  assert.equal(partClaude.sourceCoverage, 'partial');
  assert.equal(partClaude.calls, 1);
  assert.equal(partClaude.missingSessions, 1);

  // Resumed Claude step with incomplete resume source -> unavailable (never counted from copies!)
  const badResumed = findCov('run-partial', 'fix-r2');
  assert.equal(badResumed.sourceStatus, 'incomplete-resume-source');
  assert.equal(badResumed.sourceCoverage, 'unavailable');
  assert.equal(badResumed.calls, null);

  // Escaping symlink & escaping sessionId -> mismatched, calls null
  const escCodex = findCov('run-escape', 'implement');
  assert.equal(escCodex.sourceStatus, 'mismatched');
  assert.equal(escCodex.sourceCoverage, 'unavailable');
  assert.equal(escCodex.calls, null);
  const escClaude = findCov('run-escape', 'review-r1');
  assert.equal(escClaude.sourceStatus, 'mismatched');
  assert.equal(escClaude.sourceCoverage, 'unavailable');
  assert.equal(escClaude.calls, null);

  // Content-mismatched workflow_id & sessionId -> mismatched, calls null
  assert.equal(findCov('run-wrong-id', 'implement').sourceStatus, 'mismatched');
  assert.equal(findCov('run-wrong-id', 'review-r1').sourceStatus, 'mismatched');

  // Text & JSON parity on Evidence coverage table
  const textCov = parseSectionLines(text, data.projects[0].project, 'current', 'Evidence coverage');
  assert.equal(textCov.length, cov.length);
  assert.ok(textCov.some((cols) => cols[0] === 'run-zero' && cols[6] === 'complete' && cols[8] === '0'));
  assert.ok(textCov.some((cols) => cols[0] === 'run-missing' && cols[6] === 'missing' && cols[8] === 'unavailable'));
  assert.ok(textCov.some((cols) => cols[0] === 'run-partial' && cols[3] === 'implement' && cols[6] === 'partial' && cols[8] === '1'));
  assert.equal(text.includes(ESCAPE_SENTINEL), false);
  assert.equal(JSON.stringify(data).includes(ESCAPE_SENTINEL), false);
});

test('DoD 1 containment: escaping paths and symlinks are rejected before fs.readFileSync opens the target', () => {
  const f = makeFixture('no-open-escape');
  const outside = path.join(f.root, 'outside.jsonl');
  fs.writeFileSync(outside, '{"should":"never-open"}\n');

  const artifacts = path.join(f.workspace, 'artifacts', 'runs', 'run-link');
  fs.mkdirSync(artifacts, { recursive: true });
  fs.symlinkSync(outside, path.join(f.workspace, 'logs', 'run-link.jsonl'));

  const claudeFolder = path.join(f.claudeDir, 'projects', 'proj-link');
  fs.mkdirSync(claudeFolder, { recursive: true });
  fs.symlinkSync(outside, path.join(claudeFolder, 'link-s.jsonl'));

  const opened = [];
  const origReadFileSync = fs.readFileSync;
  fs.readFileSync = function spy(target, ...rest) {
    opened.push(String(target));
    return origReadFileSync.call(this, target, ...rest);
  };
  try {
    assert.equal(readArchonLog(artifacts, 'run-link', 'hornbook-task', null).status, 'mismatched');
    assert.equal(readTranscript(claudeFolder, 'link-s', { validateSession: true }).problem, 'mismatched');
    assert.equal(readTranscript(claudeFolder, '../outside', { validateSession: true }).problem, 'mismatched');
  } finally {
    fs.readFileSync = origReadFileSync;
  }
  assert.deepEqual(opened, [], 'escaping symlink or path traversal must be rejected before opening');
});

test('N2: a project-level evidence gap reaches workflow and grouped tool and component rows', () => {
  const f = makeFixture('gap-rows');
  const SID = 'SID_GAP';
  const step = { provider: 'claude', model: 'sonnet', state: 'completed', sessionIds: [SID], origin: 'fresh', resumeFrom: null };
  f.addRun('run-gap', CUR_TS, {
    task: 'APP-77',
    steps: { implement: step },
    bindings: { implement: { provider: 'claude', requestedModel: 'sonnet', effort: 'high' } },
    claudeSessions: {
      [SID]: [
        claudeHook('g-h1', {
          type: 'hook_success', hookEvent: 'SessionStart', command: 'node .claude/skills/hb-core/hooks/session-start.mjs',
          stdout: JSON.stringify({ hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: '# Effective harness policy' } }),
        }, SID),
        claudeAssistant('g-a1', '2026-11-03T10:00:01.000Z', [
          { type: 'tool_use', id: 'g-t1', name: 'Read', input: { file_path: 'a.mjs' } },
        ], SID),
        claudeUser('g-u1', '2026-11-03T10:00:01.050Z', [
          { type: 'tool_result', tool_use_id: 'g-t1', is_error: false, content: 'ok' },
        ], SID),
      ],
    },
  });
  // A recorded verdict whose run record is gone is a project-level gap: other rows cannot claim full coverage.
  f.append({ run: 'run-ghost', workflow: 'hornbook-task', verdict: 'passed', artifacts: path.join(f.root, 'gone'), at: CUR_TS });

  const { data } = runBoth(f.project, [...CURRENT, '--by', 'day']);
  const rows = data.projects[0].current.rows;
  const findRow = (measureId, match) => rows.find((r) => r.measureId === measureId && match(r.dimensions));
  const wfTool = findRow('tools.calls', (d) => d.workflow === 'hornbook-task');
  assert.equal(wfTool.sourceCoverage, 'partial');
  assert.equal(wfTool.eligibleCount, null);
  assert.equal(wfTool.value, 1);
  const groupTool = findRow('tools.calls', (d) => d.since !== undefined);
  assert.equal(groupTool.sourceCoverage, 'partial');
  assert.equal(groupTool.eligibleCount, null);
  const wfComp = findRow('components.firings', (d) => d.workflow === 'hornbook-task');
  assert.equal(wfComp.sourceCoverage, 'partial');
  assert.equal(wfComp.eligibleCount, null);
  assert.equal(wfComp.value, 1);
  const groupComp = findRow('components.firings', (d) => d.since !== undefined);
  assert.equal(groupComp.sourceCoverage, 'partial');
  assert.equal(groupComp.eligibleCount, null);
});

test('N3: a project-level evidence gap reaches the per-tool summary and every tool rollup', () => {
  const f = makeFixture('gap-rollups');
  const SID_CALLS = 'SID_GAP_ROLLUP_CALLS';
  const SID_EMPTY = 'SID_GAP_ROLLUP_EMPTY';
  f.addRun('run-gap-rollup', CUR_TS, {
    task: 'APP-88',
    steps: {
      implement: { provider: 'claude', model: 'sonnet', state: 'completed', sessionIds: [SID_CALLS], origin: 'fresh', resumeFrom: null },
      'review-r1': { provider: 'claude', model: 'sonnet', state: 'completed', sessionIds: [SID_EMPTY], origin: 'fresh', resumeFrom: null },
    },
    bindings: {
      implement: { provider: 'claude', requestedModel: 'sonnet', effort: 'high' },
      'review-r1': { provider: 'claude', requestedModel: 'sonnet', effort: 'high' },
    },
    claudeSessions: {
      [SID_CALLS]: [
        claudeAssistant('r-a1', '2026-11-03T10:00:01.000Z', [
          { type: 'tool_use', id: 'r-t1', name: 'Read', input: { file_path: 'a.mjs' } },
        ], SID_CALLS),
        claudeUser('r-u1', '2026-11-03T10:00:01.050Z', [
          { type: 'tool_result', tool_use_id: 'r-t1', is_error: false, content: 'ok' },
        ], SID_CALLS),
      ],
      [SID_EMPTY]: [
        claudeHook('r-h1', {
          type: 'hook_success', hookEvent: 'SessionStart', command: 'node .claude/skills/hb-core/hooks/session-start.mjs',
          stdout: JSON.stringify({ hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: '# Effective harness policy' } }),
        }, SID_EMPTY),
      ],
    },
  });
  // A recorded verdict whose run record is gone is a project-level gap: no tool table can claim full coverage.
  f.append({ run: 'run-ghost-rollup', workflow: 'hornbook-task', verdict: 'passed', artifacts: path.join(f.root, 'gone-rollup'), at: CUR_TS });

  const { data, text } = runBoth(f.project, [...CURRENT, '--by', 'day']);
  const cur = data.projects[0].current;

  const toolRow = cur.tools.find((r) => r.tool === 'Read');
  assert.equal(toolRow.sourceCoverage, 'partial');
  assert.equal(toolRow.calls, 1);

  const stepCall = cur.rollups.steps.find((r) => r.step === 'implement');
  assert.equal(stepCall.sourceCoverage, 'partial');
  assert.equal(stepCall.calls, 1);
  const stepEmpty = cur.rollups.steps.find((r) => r.step === 'review-r1');
  assert.equal(stepEmpty.sourceCoverage, 'unavailable');
  assert.equal(stepEmpty.calls, null);

  const runRow = cur.rollups.runs.find((r) => r.run === 'run-gap-rollup');
  assert.equal(runRow.sourceCoverage, 'partial');
  assert.equal(runRow.calls, 1);
  const taskRow = cur.rollups.tasks.find((r) => r.task === 'APP-88');
  assert.equal(taskRow.sourceCoverage, 'partial');
  assert.equal(taskRow.calls, 1);
  const stepToolRow = cur.rollups.stepTools.find((r) => r.step === 'implement' && r.tool === 'Read');
  assert.equal(stepToolRow.sourceCoverage, 'partial');
  assert.equal(stepToolRow.calls, 1);
  const bindingRow = cur.rollups.bindings.find((r) => r.provider === 'claude');
  assert.equal(bindingRow.sourceCoverage, 'partial');
  assert.equal(bindingRow.calls, 1);
  assert.equal(cur.rollups.groups.length, 1);
  assert.equal(cur.rollups.groups[0].sourceCoverage, 'partial');
  assert.equal(cur.rollups.groups[0].calls, 1);

  // Text/JSON parity: the same coverage shows in the text tables.
  const textTools = parseSectionLines(text, data.projects[0].project, 'current', 'Tools');
  const textTool = textTools.find((cols) => cols[0] === 'Read');
  assert.equal(textTool[7], toolRow.sourceCoverage);
  const textSteps = parseSectionLines(text, data.projects[0].project, 'current', 'Tool rollups (steps)');
  for (const row of cur.rollups.steps) {
    const textRow = textSteps.find((cols) => cols[1] === row.step);
    assert.ok(textRow, `text has a step row for ${row.step}`);
    assert.equal(textRow[5], row.calls === null ? 'unavailable' : String(row.calls));
    assert.equal(textRow[11], row.sourceCoverage);
  }
});

test('in-process metricsReport and formatMetrics match CLI output and handle empty windows cleanly', () => {
  const f = makeFixture('empty-window');
  const sources = [{ project: f.project, sources: readMetricSources(f.project) }];
  const windows = metricWindows({ since: '2026-11-01', until: '2026-11-08' });
  const report = metricsReport(sources, windows);
  assert.equal(report.schemaVersion, 2);
  assert.equal(report.projects[0].current.tools.length, 0);
  assert.equal(report.projects[0].current.components.length, 0);
  assert.equal(report.projects[0].current.rows.find((r) => r.measureId === 'tools.calls').value, 0);
  const project = String.raw`C:\work space\app.v1`;
  const windowsReport = metricsReport([{ ...sources[0], project }], windows);
  assert.equal(windowsReport.projects[0].project, project);
  parseSectionLines(formatMetrics(windowsReport), project, 'current', 'Tools');
  const formatted = formatMetrics(report);
  assert.match(formatted, /Tool calls \(tools\.calls\)/);
  assert.match(formatted, /Observed hook firings \(components\.firings\)/);
});
