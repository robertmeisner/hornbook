import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { renderTask, taskFileName, taskVersion, parseTask } from '../components/backlog/lib/format.mjs';
import { readLedgerHistory } from '../components/backlog/lib/flow-history.mjs';
import { resolveWorkflowRoute, workflowConfig } from '../components/backlog/lib/remotes.mjs';
import { TEST_TMP } from './temp-root.mjs';

const CLI = path.resolve('bin/hb.mjs');
const HARNESS = 'hornbook-0.12.271';
const actorOf = (id) => ({
  id,
  kind: id.startsWith('human:') ? 'human' : 'agent',
  host: id.split(':')[0],
  session: `sess-${id}`,
  model: 'fixture-model',
});

function gitRun(cwd, args, { input, env } = {}) {
  const res = spawnSync('git', args, {
    cwd,
    input,
    encoding: 'utf8',
    env: { ...process.env, LC_ALL: 'C', LANG: 'C', LANGUAGE: 'C', ...env },
    windowsHide: true,
  });
  assert.equal(res.status, 0, `git ${args.join(' ')} failed: ${res.stderr}`);
  return res.stdout.trim();
}

function invoke(project, args, env = {}) {
  return spawnSync(process.execPath, [CLI, 'metrics', ...args], {
    cwd: project,
    encoding: 'utf8',
    env: { ...process.env, ...env },
    windowsHide: true,
  });
}

function metricsJson(project, ...args) {
  const res = invoke(project, [...args, '--json']);
  assert.equal(res.status, 0, res.stderr);
  return JSON.parse(res.stdout);
}

function metricsText(project, ...args) {
  const res = invoke(project, args);
  assert.equal(res.status, 0, res.stderr);
  return res.stdout;
}

function findRow(window, measureId, dims = {}) {
  const keys = Object.keys(dims).sort();
  const row = window.rows.find((r) => {
    if (r.measureId !== measureId) return false;
    const rKeys = Object.keys(r.dimensions).sort();
    return rKeys.length === keys.length && keys.every((k) => r.dimensions[k] === dims[k]);
  });
  assert.ok(row, `${measureId} ${JSON.stringify(dims)} row must exist`);
  return row;
}

// Fast deterministic Git + ledger fixture builder with exact UTC committer timestamps and real code commits.
function makeLedgerFixture(name, {
  active = { release: 'rel-1', history: [{ release: 'rel-1', at: '2026-10-01T00:00:00Z' }] },
  route = 'origin',
  roleDefaults = { po: 'human:alice', owner: 'human:alice', coordinator: 'claude:coord', implementer: 'pool:agents' },
} = {}) {
  const root = path.join(TEST_TMP, name);
  const project = path.join(root, 'repo');
  const originBare = path.join(root, 'origin.git');
  fs.mkdirSync(project, { recursive: true });
  fs.mkdirSync(originBare, { recursive: true });

  gitRun(originBare, ['init', '--bare', '-q']);
  gitRun(project, ['init', '-q', '-b', 'main']);
  gitRun(project, ['config', 'user.name', 'Fixture']);
  gitRun(project, ['config', 'user.email', 'fixture@example.invalid']);
  gitRun(project, ['remote', 'add', 'origin', originBare]);

  const state = path.join(project, '.hornbook');
  fs.mkdirSync(state, { recursive: true });
  fs.writeFileSync(path.join(state, 'active.json'), JSON.stringify(active));
  fs.writeFileSync(path.join(state, 'runs.jsonl'), '');

  let privateBare = null;
  let ledgerRef = 'refs/remotes/origin/hb/backlog';
  if (route !== 'origin') {
    privateBare = path.join(root, `${route}.git`);
    fs.mkdirSync(privateBare, { recursive: true });
    gitRun(privateBare, ['init', '--bare', '-q']);
    gitRun(project, ['remote', 'add', route, privateBare]);
    fs.writeFileSync(path.join(project, 'hornbook.json'), JSON.stringify({ workflowRemote: route }));
    const cfg = workflowConfig(project, (cwd, args, opts) => {
      const r = spawnSync('git', args, { cwd, encoding: opts?.bytes ? 'buffer' : 'utf8', env: { ...process.env, ...opts?.env }, windowsHide: true });
      return { ok: r.status === 0, status: r.status, out: opts?.bytes || opts?.raw ? r.stdout : String(r.stdout ?? '').trim(), err: String(r.stderr ?? '').trim() };
    });
    const resolved = resolveWorkflowRoute(project, cfg, (cwd, args, opts) => {
      const r = spawnSync('git', args, { cwd, encoding: opts?.bytes ? 'buffer' : 'utf8', env: { ...process.env, ...opts?.env }, windowsHide: true });
      return { ok: r.status === 0, status: r.status, out: opts?.bytes || opts?.raw ? r.stdout : String(r.stdout ?? '').trim(), err: String(r.stderr ?? '').trim() };
    });
    ledgerRef = resolved.ref('hb/backlog');
  }

  // Seed main code commit (used as base for real code commits).
  fs.writeFileSync(path.join(project, 'app.txt'), 'base\n');
  gitRun(project, ['add', 'app.txt']);
  gitRun(project, ['commit', '-qm', 'base'], {
    env: { GIT_AUTHOR_DATE: '2026-10-01T00:00:00Z', GIT_COMMITTER_DATE: '2026-10-01T00:00:00Z' },
  });
  const baseCommit = gitRun(project, ['rev-parse', 'HEAD']);

  // Create a real code commit on top of `parent` for authentic revCount/patchId/isAncestor checks.
  let codeSeq = 0;
  function makeCodeCommit(parent = baseCommit, tag = `change-${++codeSeq}`) {
    const blob = gitRun(project, ['hash-object', '-w', '--stdin'], { input: `${tag}\n` });
    const tree = gitRun(project, ['mktree'], { input: `100644 blob ${blob}\t${tag}.txt\n` });
    return gitRun(project, ['commit-tree', tree, '-p', parent, '-m', tag], {
      env: { GIT_AUTHOR_DATE: '2026-10-01T00:00:00Z', GIT_COMMITTER_DATE: '2026-10-01T00:00:00Z' },
    });
  }

  // Ledger state built as commits on `ref`.
  function makeLedgerStream(targetRef) {
    const files = new Map();
    let tip = null;
    let receiptSeq = 0;

    function writeTree(map) {
      const dirs = new Map();
      const entries = [];
      for (const [p, blob] of map) {
        const slash = p.indexOf('/');
        if (slash < 0) entries.push(`100644 blob ${blob}\t${p}`);
        else {
          const dir = p.slice(0, slash);
          if (!dirs.has(dir)) dirs.set(dir, new Map());
          dirs.get(dir).set(p.slice(slash + 1), blob);
        }
      }
      for (const [dir, sub] of dirs) {
        const subTree = writeTree(sub);
        entries.push(`040000 tree ${subTree}\t${dir}`);
      }
      return gitRun(project, ['mktree'], { input: `${entries.join('\n')}\n` });
    }

    function commit(atIso, changes, message = 'ledger update') {
      for (const [filePath, content] of changes) {
        if (content === null) files.delete(filePath);
        else files.set(filePath, gitRun(project, ['hash-object', '-w', '--stdin'], { input: content }));
      }
      const tree = writeTree(files);
      const args = ['commit-tree', tree, ...(tip ? ['-p', tip] : []), '-m', message];
      tip = gitRun(project, args, {
        env: { GIT_AUTHOR_DATE: atIso, GIT_COMMITTER_DATE: atIso },
      });
      gitRun(project, ['update-ref', targetRef, tip]);
      return tip;
    }

    function taskSpec(id, {
      title = `Task ${id}`,
      status = 'IDEA',
      created_date = '2026-11-02 00:00',
      po = roleDefaults.po ?? 'human:alice',
      owner = roleDefaults.owner ?? 'human:alice',
      coordinator = roleDefaults.coordinator ?? 'claude:coord',
      implementer = roleDefaults.implementer ?? 'pool:agents',
      dependencies = [],
      parent_task_id,
      questions = '',
      paths = ['src/a.mjs'],
    } = {}) {
      const meta = {
        id,
        title,
        ...(parent_task_id ? { parent_task_id } : {}),
        status,
        created_date,
        labels: [],
        dependencies,
        ordinal: 1,
        po,
        owner,
        coordinator,
        implementer,
        baseline: 'main',
        integration: 'main',
        environment: 'Linux',
        paths,
        permissions: 'Local only',
      };
      const sections = {
        description: `Outcome for ${id}`,
        scope: `Scope for ${id}`,
        excluded: 'Nothing else',
        acceptance: [{ checked: false, text: `Check ${id}` }],
        dod: [{ checked: false, text: `Tests pass for ${id}` }],
        plan: `Plan for ${id}`,
        questions,
        notes: '',
        summary: '',
      };
      const raw = renderTask(meta, sections);
      const file = `tasks/${taskFileName(id, title)}`;
      const version = taskVersion(parseTask(raw));
      return { id, file, raw, version, meta, sections };
    }

    function receipt(taskId, type, actorId, role, atIso, extra = {}) {
      receiptSeq += 1;
      const stamp = atIso.replace(/[-:.]/g, '').replace('Z', '000Z');
      const file = `receipts/${taskId}/${stamp}-${String(receiptSeq).padStart(4, '0')}-${type}.json`;
      const data = { task: taskId, type, at: atIso, actor: actorOf(actorId), role, harness: HARNESS, ...extra };
      return [file, `${JSON.stringify(data, null, 2)}\n`];
    }

    // Seed config.yml + hb.json at an initial commit.
    function init(atIso, defaults = roleDefaults) {
      const rdLines = Object.entries(defaults).filter(([, v]) => v).map(([k, v]) => `  ${k}: '${v}'`);
      const config = `project_name: fixture\ntask_prefix: APP\n${rdLines.length ? `role_defaults:\n${rdLines.join('\n')}\n` : ''}`;
      return commit(atIso, [
        ['config.yml', config],
        ['hb.json', JSON.stringify({ integration: 'main' })],
      ], 'Init ledger');
    }

    return { commit, taskSpec, receipt, init, files, tip: () => tip, ref: targetRef };
  }

  const ledger = makeLedgerStream(ledgerRef);
  const decoy = route !== 'origin' ? makeLedgerStream('refs/remotes/origin/hb/backlog') : null;
  return { root, project, state, baseCommit, makeCodeCommit, ledger, decoy, ledgerRef };
}

test('AC #1 completion cohort fixture reports lead and cycle medians with usable and cohort counts', () => {
  const f = makeLedgerFixture('ac1-cohort');
  f.ledger.init('2026-11-01T00:00:00Z');

  // Regular completion 1: lead 2h (02:00 -> 04:00), cycle 1h (03:00 -> 04:00)
  // Regular completion 2: lead 9h (01:00 -> 10:00), cycle 3h (07:00 -> 10:00)
  // Direct delivery 3: lead 6h (06:00 -> 12:00), no READY start
  // Open import 4: migrated at READY (08:00), completed at 14:00 -> missing lead & cycle starts
  // Import already at DONE 5: snapshot only (09:00), seeded for deduplication -> contributes 0
  const t1 = f.ledger.taskSpec('APP-1', { created_date: '2026-11-02 02:00' });
  const t2 = f.ledger.taskSpec('APP-2', { created_date: '2026-11-02 01:00' });
  const t3 = f.ledger.taskSpec('APP-3', { created_date: '2026-11-02 06:00' });
  const t4 = f.ledger.taskSpec('APP-4', { created_date: '2026-10-20', status: 'READY' });
  const t5 = f.ledger.taskSpec('APP-5', { created_date: '2026-10-10', status: 'DONE' });

  const c1 = f.makeCodeCommit(f.baseCommit, 'app-1');
  const c2 = f.makeCodeCommit(f.baseCommit, 'app-2');
  const c3 = f.makeCodeCommit(f.baseCommit, 'app-3');
  const c4 = f.makeCodeCommit(f.baseCommit, 'app-4');

  const v1 = f.ledger.receipt('APP-1', 'verify', 'claude:coord', 'coordinator', '2026-11-02T03:30:00Z', {
    integrated: c1, integration: 'main', range: { base: f.baseCommit, head: c1 }, reviewedHead: c1, checks: [{ name: 'test', exitCode: 0 }],
  });
  const v2 = f.ledger.receipt('APP-2', 'verify', 'claude:coord', 'coordinator', '2026-11-02T09:00:00Z', {
    integrated: c2, integration: 'main', range: { base: f.baseCommit, head: c2 }, reviewedHead: c2, checks: [{ name: 'test', exitCode: 0 }],
  });
  const rev3 = f.ledger.receipt('APP-3', 'review', 'claude:rev', 'coordinator', '2026-11-02T11:00:00Z', {
    base: f.baseCommit, head: c3, verdict: 'approve', findings: [],
  });
  const dir3 = f.ledger.receipt('APP-3', 'direct', 'human:alice', 'owner', '2026-11-02T11:00:00Z', {
    route: 'direct', taskVersion: t3.version, integrated: c3, integration: 'main',
    range: { base: f.baseCommit, head: c3 }, files: ['app-3.txt'], implementers: ['codex:w1'],
    review: { receipt: rev3[0], reviewer: 'claude:rev' },
    checks: [{ name: 'test', command: 'npm test', exitCode: 0 }], checksCommit: c3, channel: 'direct fix',
  });
  const v4 = f.ledger.receipt('APP-4', 'verify', 'claude:coord', 'coordinator', '2026-11-02T13:00:00Z', {
    integrated: c4, integration: 'main', range: { base: f.baseCommit, head: c4 }, reviewedHead: c4, checks: [{ name: 'test', exitCode: 0 }],
  });

  // Commits in chronological first-parent order:
  f.ledger.commit('2026-11-02T01:00:00Z', [[t2.file, t2.raw]]);
  f.ledger.commit('2026-11-02T02:00:00Z', [[t1.file, t1.raw]]);
  f.ledger.commit('2026-11-02T02:30:00Z', [
    f.ledger.receipt('APP-1', 'draft', 'claude:drafter', 'coordinator', '2026-11-02T02:30:00Z', { taskVersion: t1.version }),
    f.ledger.receipt('APP-1', 'grill', 'codex:reviewer', 'coordinator', '2026-11-02T02:30:00Z', { taskVersion: t1.version, findings: [] }),
  ]);
  f.ledger.commit('2026-11-02T03:00:00Z', [
    f.ledger.receipt('APP-1', 'po-decision', 'human:alice', 'po', '2026-11-02T03:00:00Z', { outcome: 'approve', taskVersion: t1.version, channel: 'approved' }),
  ]);
  f.ledger.commit('2026-11-02T03:30:00Z', [
    f.ledger.receipt('APP-1', 'claim', 'codex:w1', 'implementer', '2026-11-02T03:10:00Z', { taskVersion: t1.version, branch: 'hb/task/APP-1', baseline: f.baseCommit }),
    f.ledger.receipt('APP-1', 'run', 'codex:w1', 'implementer', '2026-11-02T03:20:00Z', { run: 'r1', head: c1, verdict: 'passed' }),
    f.ledger.receipt('APP-1', 'review', 'claude:rev', 'coordinator', '2026-11-02T03:25:00Z', { base: f.baseCommit, head: c1, findings: [] }),
    v1,
  ]);
  f.ledger.commit('2026-11-02T04:00:00Z', [
    f.ledger.receipt('APP-1', 'owner-decision', 'human:alice', 'owner', '2026-11-02T04:00:00Z', { outcome: 'accept', verify: v1[0], channel: 'ok' }),
  ]);
  f.ledger.commit('2026-11-02T05:00:00Z', [
    f.ledger.receipt('APP-2', 'draft', 'claude:drafter', 'coordinator', '2026-11-02T05:00:00Z', { taskVersion: t2.version }),
    f.ledger.receipt('APP-2', 'grill', 'codex:reviewer', 'coordinator', '2026-11-02T05:00:00Z', { taskVersion: t2.version, findings: [] }),
  ]);
  f.ledger.commit('2026-11-02T06:00:00Z', [[t3.file, t3.raw]]);
  f.ledger.commit('2026-11-02T07:00:00Z', [
    f.ledger.receipt('APP-2', 'po-decision', 'human:alice', 'po', '2026-11-02T07:00:00Z', { outcome: 'approve', taskVersion: t2.version, channel: 'approved' }),
  ]);
  f.ledger.commit('2026-11-02T08:00:00Z', [
    [t4.file, t4.raw],
    f.ledger.receipt('APP-4', 'migrated', 'claude:coord', 'coordinator', '2026-11-02T08:00:00Z', { legacyStage: 'READY', history: 'old.md#APP-4', taskVersion: t4.version }),
  ]);
  f.ledger.commit('2026-11-02T09:00:00Z', [
    f.ledger.receipt('APP-2', 'claim', 'codex:w1', 'implementer', '2026-11-02T08:00:00Z', { taskVersion: t2.version, branch: 'hb/task/APP-2', baseline: f.baseCommit }),
    f.ledger.receipt('APP-2', 'run', 'codex:w1', 'implementer', '2026-11-02T08:30:00Z', { run: 'r2', head: c2, verdict: 'passed' }),
    f.ledger.receipt('APP-2', 'review', 'claude:rev', 'coordinator', '2026-11-02T08:45:00Z', { base: f.baseCommit, head: c2, findings: [] }),
    v2,
    [t5.file, t5.raw],
    f.ledger.receipt('APP-5', 'migrated', 'claude:coord', 'coordinator', '2026-11-02T09:00:00Z', { legacyStage: 'DONE', history: 'old.md#APP-5', taskVersion: t5.version }),
  ]);
  f.ledger.commit('2026-11-02T10:00:00Z', [
    f.ledger.receipt('APP-2', 'owner-decision', 'human:alice', 'owner', '2026-11-02T10:00:00Z', { outcome: 'accept', verify: v2[0], channel: 'ok' }),
  ]);
  f.ledger.commit('2026-11-02T11:00:00Z', [rev3, dir3]);
  f.ledger.commit('2026-11-02T12:00:00Z', [
    f.ledger.receipt('APP-3', 'owner-decision', 'human:alice', 'owner', '2026-11-02T12:00:00Z', { outcome: 'accept', verify: dir3[0], channel: 'ok' }),
  ]);
  f.ledger.commit('2026-11-02T13:00:00Z', [
    f.ledger.receipt('APP-4', 'claim', 'codex:w1', 'implementer', '2026-11-02T12:10:00Z', { taskVersion: t4.version, branch: 'hb/task/APP-4', baseline: f.baseCommit }),
    f.ledger.receipt('APP-4', 'run', 'codex:w1', 'implementer', '2026-11-02T12:30:00Z', { run: 'r4', head: c4, verdict: 'passed' }),
    f.ledger.receipt('APP-4', 'review', 'claude:rev', 'coordinator', '2026-11-02T12:45:00Z', { base: f.baseCommit, head: c4, findings: [] }),
    v4,
  ]);
  f.ledger.commit('2026-11-02T14:00:00Z', [
    f.ledger.receipt('APP-4', 'owner-decision', 'human:alice', 'owner', '2026-11-02T14:00:00Z', { outcome: 'accept', verify: v4[0], channel: 'ok' }),
  ]);

  const report = metricsJson(f.project, '--since', '2026-11-02T00:00:00Z', '--until', '2026-11-03T00:00:00Z');
  const [p] = report.projects;
  const lead = findRow(p.current, 'flow.lead_time');
  const cycle = findRow(p.current, 'flow.cycle_time');
  const throughput = findRow(p.current, 'flow.throughput');

  assert.ok(lead, 'flow.lead_time row must exist');
  assert.equal(lead.value, 21_600_000);
  assert.equal(lead.sampleSize, 3);
  assert.equal(lead.eligibleCount, 4);
  assert.equal(lead.sourceCoverage, 'partial');

  assert.ok(cycle, 'flow.cycle_time row must exist');
  assert.equal(cycle.value, 7_200_000);
  assert.equal(cycle.sampleSize, 2);
  assert.equal(cycle.eligibleCount, 4);
  assert.equal(cycle.sourceCoverage, 'partial');

  assert.ok(throughput, 'flow.throughput row must exist');
  assert.equal(throughput.value, 4);
  assert.equal(throughput.sampleSize, 4);
  assert.equal(throughput.eligibleCount, 4);
  assert.equal(throughput.sourceCoverage, 'complete');
});

test('AC #2 clipped stage stays fixture clips READY stays and splits them at activation', () => {
  const f = makeLedgerFixture('ac2-stage-stays', {
    active: {
      release: 'rel-2',
      history: [
        { release: 'rel-1', at: '2026-11-01T12:00:00Z' },
        { release: 'rel-2', at: '2026-11-02T01:00:00Z' },
      ],
    },
  });
  f.ledger.init('2026-11-01T00:00:00Z');

  // S-1 enters READY at 23:00Z on Nov 1 (before window start 00:00Z), claimed at 01:00Z on Nov 2 -> 1h inside window (under rel-1)
  const s1 = f.ledger.taskSpec('APP-1', { created_date: '2026-11-01 22:00' });
  f.ledger.commit('2026-11-01T23:00:00Z', [
    [s1.file, s1.raw],
    f.ledger.receipt('APP-1', 'draft', 'claude:drafter', 'coordinator', '2026-11-01T23:00:00Z', { taskVersion: s1.version }),
    f.ledger.receipt('APP-1', 'grill', 'codex:rev', 'coordinator', '2026-11-01T23:00:00Z', { taskVersion: s1.version, findings: [] }),
    f.ledger.receipt('APP-1', 'po-decision', 'human:alice', 'po', '2026-11-01T23:00:00Z', { outcome: 'approve', taskVersion: s1.version, channel: 'ok' }),
  ]);

  // S-2 enters READY at 00:00Z on Nov 2, claimed at 02:00Z on Nov 2 -> 2h inside window (1h under rel-1, 1h under rel-2)
  const s2 = f.ledger.taskSpec('APP-2', { created_date: '2026-11-02 00:00' });
  f.ledger.commit('2026-11-02T00:00:00Z', [
    [s2.file, s2.raw],
    f.ledger.receipt('APP-2', 'draft', 'claude:drafter', 'coordinator', '2026-11-02T00:00:00Z', { taskVersion: s2.version }),
    f.ledger.receipt('APP-2', 'grill', 'codex:rev', 'coordinator', '2026-11-02T00:00:00Z', { taskVersion: s2.version, findings: [] }),
    f.ledger.receipt('APP-2', 'po-decision', 'human:alice', 'po', '2026-11-02T00:00:00Z', { outcome: 'approve', taskVersion: s2.version, channel: 'ok' }),
  ]);

  f.ledger.commit('2026-11-02T01:00:00Z', [
    f.ledger.receipt('APP-1', 'claim', 'codex:w1', 'implementer', '2026-11-02T01:00:00Z', { taskVersion: s1.version, branch: 'hb/task/APP-1', baseline: f.baseCommit }),
  ]);
  f.ledger.commit('2026-11-02T02:00:00Z', [
    f.ledger.receipt('APP-2', 'claim', 'codex:w2', 'implementer', '2026-11-02T02:00:00Z', { taskVersion: s2.version, branch: 'hb/task/APP-2', baseline: f.baseCommit }),
  ]);

  const report = metricsJson(f.project, '--since', '2026-11-02T00:00:00Z', '--until', '2026-11-02T06:00:00Z', '--by', 'release');
  const [p] = report.projects;

  const totalReady = findRow(p.current, 'flow.stage_time', { stage: 'READY' });
  const rel1Ready = findRow(p.current, 'flow.stage_time', { stage: 'READY', release: 'rel-1' });
  const rel2Ready = findRow(p.current, 'flow.stage_time', { stage: 'READY', release: 'rel-2' });

  assert.ok(totalReady, 'flow.stage_time READY row must exist');
  assert.equal(totalReady.value, 10_800_000);
  assert.equal(totalReady.sampleSize, 2);
  assert.equal(totalReady.sourceCoverage, 'complete');

  assert.ok(rel1Ready, 'flow.stage_time READY rel-1 row must exist');
  assert.equal(rel1Ready.value, 7_200_000);

  assert.ok(rel2Ready, 'flow.stage_time READY rel-2 row must exist');
  assert.equal(rel2Ready.value, 3_600_000);
});

test('AC #3 human wait union fixture sums overlapping human queues once per task and ignores agent queues', () => {
  const f = makeLedgerFixture('ac3-human-wait');
  f.ledger.init('2026-11-02T00:00:00Z');

  // Task W-1: human PO + human owner
  const q1Open = '- [ ] material: owner: Question one?';
  const q1AndQ2 = '- [ ] material: owner: Question one?\n- [ ] material: owner: Question two?';
  const q1DoneQ2Open = '- [x] material: owner: Question one? Yes.\n- [ ] material: owner: Question two?';
  const bothDone = '- [x] material: owner: Question one? Yes.\n- [x] material: owner: Question two? Yes.';

  const w1a = f.ledger.taskSpec('APP-1', { created_date: '2026-11-02 01:00', questions: q1Open });
  const w1b = f.ledger.taskSpec('APP-1', { created_date: '2026-11-02 01:00', questions: q1AndQ2 });
  const w1c = f.ledger.taskSpec('APP-1', { created_date: '2026-11-02 01:00', questions: q1DoneQ2Open });
  const w1d = f.ledger.taskSpec('APP-1', { created_date: '2026-11-02 01:00', questions: bothDone });
  assert.equal(w1a.version, w1d.version, 'question-only saves preserve task version');

  // Task W-2: agent-authorized PO and owner -> contributes 0 ms (interleaved in chronological order)
  const w2a = f.ledger.taskSpec('APP-2', {
    created_date: '2026-11-02 01:00', po: 'claude:po', owner: 'claude:owner', questions: q1Open,
  });
  const w2b = f.ledger.taskSpec('APP-2', {
    created_date: '2026-11-02 01:00', po: 'claude:po', owner: 'claude:owner', questions: '- [x] material: owner: Question one? Settled.',
  });

  // 01:00 - 03:00 Q1 open (2h); 02:00 - 04:00 Q2 open (2h, overlaps Q1 by 1h) => union 3h (10,800,000 ms)
  f.ledger.commit('2026-11-02T01:00:00Z', [
    [w1a.file, w1a.raw],
    f.ledger.receipt('APP-1', 'draft', 'claude:drafter', 'coordinator', '2026-11-02T01:00:00Z', { taskVersion: w1a.version }),
    f.ledger.receipt('APP-1', 'grill', 'codex:rev', 'coordinator', '2026-11-02T01:00:00Z', { taskVersion: w1a.version, findings: [] }),
    [w2a.file, w2a.raw],
    f.ledger.receipt('APP-2', 'draft', 'claude:drafter', 'coordinator', '2026-11-02T01:00:00Z', { taskVersion: w2a.version }),
    f.ledger.receipt('APP-2', 'grill', 'codex:rev', 'coordinator', '2026-11-02T01:00:00Z', { taskVersion: w2a.version, findings: [] }),
  ]);
  f.ledger.commit('2026-11-02T02:00:00Z', [[w1b.file, w1b.raw]]);
  f.ledger.commit('2026-11-02T03:00:00Z', [[w1c.file, w1c.raw], [w2b.file, w2b.raw]]);
  // 04:00 both questions settled -> enters REFINING with only PO approval missing (1h: 04:00 - 05:00)
  f.ledger.commit('2026-11-02T04:00:00Z', [[w1d.file, w1d.raw]]);
  f.ledger.commit('2026-11-02T05:00:00Z', [
    f.ledger.receipt('APP-1', 'po-decision', 'human:alice', 'po', '2026-11-02T05:00:00Z', { outcome: 'approve', taskVersion: w1d.version, channel: 'approved' }),
    f.ledger.receipt('APP-2', 'po-decision', 'claude:po', 'po', '2026-11-02T05:00:00Z', { outcome: 'approve', taskVersion: w2b.version, channel: 'ok' }),
  ]);
  // 06:00 reaches ACCEPTANCE -> human acceptance wait (1h: 06:00 - 07:00)
  const c1 = f.makeCodeCommit(f.baseCommit, 'w1');
  const v1 = f.ledger.receipt('APP-1', 'verify', 'claude:coord', 'coordinator', '2026-11-02T06:00:00Z', {
    integrated: c1, integration: 'main', range: { base: f.baseCommit, head: c1 }, reviewedHead: c1, checks: [{ name: 'test', exitCode: 0 }],
  });
  f.ledger.commit('2026-11-02T06:00:00Z', [
    f.ledger.receipt('APP-1', 'claim', 'codex:w1', 'implementer', '2026-11-02T05:10:00Z', { taskVersion: w1d.version, branch: 'hb/task/APP-1', baseline: f.baseCommit }),
    f.ledger.receipt('APP-1', 'run', 'codex:w1', 'implementer', '2026-11-02T05:30:00Z', { run: 'rw1', head: c1, verdict: 'passed' }),
    f.ledger.receipt('APP-1', 'review', 'claude:rev', 'coordinator', '2026-11-02T05:45:00Z', { base: f.baseCommit, head: c1, findings: [] }),
    v1,
  ]);
  f.ledger.commit('2026-11-02T07:00:00Z', [
    f.ledger.receipt('APP-1', 'owner-decision', 'human:alice', 'owner', '2026-11-02T07:00:00Z', { outcome: 'accept', verify: v1[0], channel: 'ok' }),
  ]);

  const report = metricsJson(f.project, '--since', '2026-11-02T00:00:00Z', '--until', '2026-11-02T12:00:00Z');
  const [p] = report.projects;
  const wait = findRow(p.current, 'flow.human_decision_wait');

  assert.ok(wait, 'flow.human_decision_wait row must exist');
  assert.equal(wait.value, 18_000_000);
  assert.equal(wait.sampleSize, 1);
  assert.equal(wait.eligibleCount, 1);
  assert.equal(wait.sourceCoverage, 'complete');
});

test('AC #4 historical cutoff fixture counts only leaf WIP immediately before cutoff and handles rollback spans', () => {
  const f = makeLedgerFixture('ac4-cutoff', {
    active: {
      release: 'rel-1',
      history: [
        { release: 'rel-1', at: '2026-11-02T00:00:00Z' },
        { release: 'rel-2', at: '2026-11-02T02:00:00Z' },
        { release: 'rel-1', at: '2026-11-02T04:00:00Z' },
      ],
    },
  });
  f.ledger.init('2026-11-02T00:00:00Z');

  // Parent APP-1 starts as independent task in IDEA from 01:00 to 02:00 (1h)
  const parent = f.ledger.taskSpec('APP-1', { created_date: '2026-11-02 01:00' });
  f.ledger.commit('2026-11-02T01:00:00Z', [[parent.file, parent.raw]]);

  // At 02:00 child APP-2 links to APP-1 and enters IMPLEMENTING (so APP-1 becomes parent rollup)
  const child = f.ledger.taskSpec('APP-2', { created_date: '2026-11-02 02:00', parent_task_id: 'APP-1' });
  f.ledger.commit('2026-11-02T02:00:00Z', [
    [child.file, child.raw],
    f.ledger.receipt('APP-2', 'draft', 'claude:drafter', 'coordinator', '2026-11-02T02:00:00Z', { taskVersion: child.version }),
    f.ledger.receipt('APP-2', 'grill', 'codex:rev', 'coordinator', '2026-11-02T02:00:00Z', { taskVersion: child.version, findings: [] }),
    f.ledger.receipt('APP-2', 'po-decision', 'human:alice', 'po', '2026-11-02T02:00:00Z', { outcome: 'approve', taskVersion: child.version, channel: 'ok' }),
    f.ledger.receipt('APP-2', 'claim', 'codex:w1', 'implementer', '2026-11-02T02:00:00Z', { taskVersion: child.version, branch: 'hb/task/APP-2', baseline: f.baseCommit }),
  ]);

  // At 04:00 (rollback to rel-1) child APP-2 enters ACCEPTANCE; parent APP-1 has derived stage ACCEPTANCE too
  const c2 = f.makeCodeCommit(f.baseCommit, 'child-2');
  const v2 = f.ledger.receipt('APP-2', 'verify', 'claude:coord', 'coordinator', '2026-11-02T04:00:00Z', {
    integrated: c2, integration: 'main', range: { base: f.baseCommit, head: c2 }, reviewedHead: c2, checks: [{ name: 'test', exitCode: 0 }],
  });
  f.ledger.commit('2026-11-02T04:00:00Z', [
    f.ledger.receipt('APP-2', 'run', 'codex:w1', 'implementer', '2026-11-02T03:30:00Z', { run: 'rc2', head: c2, verdict: 'passed' }),
    f.ledger.receipt('APP-2', 'review', 'claude:rev', 'coordinator', '2026-11-02T03:45:00Z', { base: f.baseCommit, head: c2, findings: [] }),
    v2,
  ]);

  // At exact cutoff 06:00 child APP-2 is accepted (DONE)
  f.ledger.commit('2026-11-02T06:00:00Z', [
    f.ledger.receipt('APP-2', 'owner-decision', 'human:alice', 'owner', '2026-11-02T06:00:00Z', { outcome: 'accept', verify: v2[0], channel: 'ok' }),
  ]);

  const report = metricsJson(f.project, '--since', '2026-11-02T00:00:00Z', '--until', '2026-11-02T06:00:00Z', '--by', 'release');
  const [p] = report.projects;

  const wipAcc = findRow(p.current, 'flow.wip', { stage: 'ACCEPTANCE' });
  assert.ok(wipAcc, 'flow.wip ACCEPTANCE row must exist');
  assert.equal(wipAcc.value, 1);
  assert.equal(wipAcc.sourceCoverage, 'complete');

  // Parent contributed 1h in IDEA before linking at 02:00, and 0 afterwards
  const ideaTime = findRow(p.current, 'flow.stage_time', { stage: 'IDEA' });
  assert.equal(ideaTime.value, 3_600_000);

  // Rollback WIP: rel-2 ended at 04:00 (immediately before 04:00 child was IMPLEMENTING);
  // rel-1's latest span is [04:00, 06:00) (immediately before 06:00 child was ACCEPTANCE).
  assert.equal(findRow(p.current, 'flow.wip', { stage: 'IMPLEMENTING', release: 'rel-2' }).value, 1);
  assert.equal(findRow(p.current, 'flow.wip', { stage: 'ACCEPTANCE', release: 'rel-2' }).value, 0);
  assert.equal(findRow(p.current, 'flow.wip', { stage: 'ACCEPTANCE', release: 'rel-1' }).value, 1);
  assert.equal(findRow(p.current, 'flow.wip', { stage: 'IMPLEMENTING', release: 'rel-1' }).value, 0);
});

test('AC #5 completion buckets fixture splits across UTC day, Monday week, activation and deduplicates reacceptance', () => {
  const f = makeLedgerFixture('ac5-buckets', {
    active: {
      release: 'rel-2',
      history: [
        { release: 'rel-1', at: '2026-10-31T00:00:00Z' },
        { release: 'rel-2', at: '2026-11-02T00:00:00Z' },
      ],
    },
  });
  f.ledger.init('2026-10-31T00:00:00Z');

  function completeTask(id, createdDate, startAt, doneAt, codeTag) {
    const t = f.ledger.taskSpec(id, { created_date: createdDate });
    const c = f.makeCodeCommit(f.baseCommit, codeTag);
    const v = f.ledger.receipt(id, 'verify', 'claude:coord', 'coordinator', startAt, {
      integrated: c, integration: 'main', range: { base: f.baseCommit, head: c }, reviewedHead: c, checks: [{ name: 'test', exitCode: 0 }],
    });
    f.ledger.commit(startAt, [
      [t.file, t.raw],
      f.ledger.receipt(id, 'draft', 'claude:drafter', 'coordinator', startAt, { taskVersion: t.version }),
      f.ledger.receipt(id, 'grill', 'codex:rev', 'coordinator', startAt, { taskVersion: t.version, findings: [] }),
      f.ledger.receipt(id, 'po-decision', 'human:alice', 'po', startAt, { outcome: 'approve', taskVersion: t.version, channel: 'ok' }),
      f.ledger.receipt(id, 'claim', 'codex:w1', 'implementer', startAt, { taskVersion: t.version, branch: `hb/task/${id}`, baseline: f.baseCommit }),
      f.ledger.receipt(id, 'run', 'codex:w1', 'implementer', startAt, { run: `run-${id}`, head: c, verdict: 'passed' }),
      f.ledger.receipt(id, 'review', 'claude:rev', 'coordinator', startAt, { base: f.baseCommit, head: c, findings: [] }),
      v,
    ]);
    f.ledger.commit(doneAt, [
      f.ledger.receipt(id, 'owner-decision', 'human:alice', 'owner', doneAt, { outcome: 'accept', verify: v[0], channel: 'ok' }),
    ]);
    return { t, c, v };
  }

  // B-1 completes 1s before Monday midnight (Sunday Nov 1, rel-1)
  const b1 = completeTask('APP-1', '2026-11-01 20:00', '2026-11-01T21:00:00Z', '2026-11-01T23:59:59Z', 'b1');
  // B-2 completes AT Monday midnight (Monday Nov 2, rel-2)
  completeTask('APP-2', '2026-11-01 21:00', '2026-11-01T22:00:00Z', '2026-11-02T00:00:00Z', 'b2');

  // Later rejection and reacceptance of B-1 on Monday Nov 2 -> must contribute 0!
  f.ledger.commit('2026-11-02T06:00:00Z', [
    f.ledger.receipt('APP-1', 'owner-decision', 'human:alice', 'owner', '2026-11-02T06:00:00Z', { outcome: 'reject', returnTo: 'IMPLEMENTING', channel: 'rework' }),
  ]);
  const c1b = f.makeCodeCommit(b1.c, 'b1-rework');
  const v1b = f.ledger.receipt('APP-1', 'verify', 'claude:coord', 'coordinator', '2026-11-02T10:00:00Z', {
    integrated: c1b, integration: 'main', range: { base: f.baseCommit, head: c1b }, reviewedHead: c1b, checks: [{ name: 'test', exitCode: 0 }],
  });
  f.ledger.commit('2026-11-02T10:00:00Z', [
    f.ledger.receipt('APP-1', 'claim', 'codex:w1', 'implementer', '2026-11-02T07:00:00Z', { taskVersion: b1.t.version, branch: 'hb/task/APP-1', baseline: f.baseCommit }),
    f.ledger.receipt('APP-1', 'run', 'codex:w1', 'implementer', '2026-11-02T08:00:00Z', { run: 'run-b1b', head: c1b, verdict: 'passed' }),
    f.ledger.receipt('APP-1', 'review', 'claude:rev', 'coordinator', '2026-11-02T09:00:00Z', { base: f.baseCommit, head: c1b, findings: [] }),
    v1b,
  ]);
  f.ledger.commit('2026-11-02T12:00:00Z', [
    f.ledger.receipt('APP-1', 'owner-decision', 'human:alice', 'owner', '2026-11-02T12:00:00Z', { outcome: 'accept', verify: v1b[0], channel: 'ok again' }),
  ]);

  const byDay = metricsJson(f.project, '--since', '2026-11-01T00:00:00Z', '--until', '2026-11-03T00:00:00Z', '--by', 'day').projects[0];
  assert.equal(findRow(byDay.current, 'flow.throughput').value, 2);
  assert.equal(findRow(byDay.current, 'flow.throughput', { since: '2026-11-01T00:00:00.000Z', until: '2026-11-02T00:00:00.000Z' }).value, 1);
  assert.equal(findRow(byDay.current, 'flow.throughput', { since: '2026-11-02T00:00:00.000Z', until: '2026-11-03T00:00:00.000Z' }).value, 1);

  const byWeek = metricsJson(f.project, '--since', '2026-11-01T00:00:00Z', '--until', '2026-11-03T00:00:00Z', '--by', 'week').projects[0];
  assert.equal(findRow(byWeek.current, 'flow.throughput', { since: '2026-11-01T00:00:00.000Z', until: '2026-11-02T00:00:00.000Z' }).value, 1);
  assert.equal(findRow(byWeek.current, 'flow.throughput', { since: '2026-11-02T00:00:00.000Z', until: '2026-11-03T00:00:00.000Z' }).value, 1);

  const byRel = metricsJson(f.project, '--since', '2026-11-01T00:00:00Z', '--until', '2026-11-03T00:00:00Z', '--by', 'release').projects[0];
  assert.equal(findRow(byRel.current, 'flow.throughput', { release: 'rel-1' }).value, 1);
  assert.equal(findRow(byRel.current, 'flow.throughput', { release: 'rel-2' }).value, 1);
});

test('DoD #1 private route ignores origin decoy, stays write-free offline, and reports history, missing-object, authority and backward-time gaps', () => {
  // 1. Private route with populated origin decoy + write-free snapshot
  const priv = makeLedgerFixture('dod-private', { route: 'private' });
  priv.ledger.init('2026-11-01T00:00:00Z');
  const pt = priv.ledger.taskSpec('APP-1', { created_date: '2026-11-02 01:00' });
  const pc = priv.makeCodeCommit(priv.baseCommit, 'priv-1');
  const pv = priv.ledger.receipt('APP-1', 'verify', 'claude:coord', 'coordinator', '2026-11-02T02:00:00Z', {
    integrated: pc, integration: 'main', range: { base: priv.baseCommit, head: pc }, reviewedHead: pc, checks: [{ name: 'test', exitCode: 0 }],
  });
  priv.ledger.commit('2026-11-02T02:00:00Z', [
    [pt.file, pt.raw],
    priv.ledger.receipt('APP-1', 'draft', 'claude:drafter', 'coordinator', '2026-11-02T02:00:00Z', { taskVersion: pt.version }),
    priv.ledger.receipt('APP-1', 'grill', 'codex:rev', 'coordinator', '2026-11-02T02:00:00Z', { taskVersion: pt.version, findings: [] }),
    priv.ledger.receipt('APP-1', 'po-decision', 'human:alice', 'po', '2026-11-02T02:00:00Z', { outcome: 'approve', taskVersion: pt.version, channel: 'ok' }),
    priv.ledger.receipt('APP-1', 'claim', 'codex:w1', 'implementer', '2026-11-02T02:00:00Z', { taskVersion: pt.version, branch: 'hb/task/APP-1', baseline: priv.baseCommit }),
    priv.ledger.receipt('APP-1', 'run', 'codex:w1', 'implementer', '2026-11-02T02:00:00Z', { run: 'rp1', head: pc, verdict: 'passed' }),
    priv.ledger.receipt('APP-1', 'review', 'claude:rev', 'coordinator', '2026-11-02T02:00:00Z', { base: priv.baseCommit, head: pc, findings: [] }),
    pv,
  ]);
  priv.ledger.commit('2026-11-02T03:00:00Z', [
    priv.ledger.receipt('APP-1', 'owner-decision', 'human:alice', 'owner', '2026-11-02T03:00:00Z', { outcome: 'accept', verify: pv[0], channel: 'ok' }),
  ]);

  // Origin decoy with 3 completed tasks (must be completely ignored on the private route!)
  priv.decoy.init('2026-11-01T00:00:00Z');
  for (const idx of [1, 2, 3]) {
    const dt = priv.decoy.taskSpec(`DEC-${idx}`, { created_date: '2026-11-02 01:00' });
    const dc = priv.makeCodeCommit(priv.baseCommit, `dec-${idx}`);
    const dv = priv.decoy.receipt(`DEC-${idx}`, 'verify', 'claude:coord', 'coordinator', '2026-11-02T02:00:00Z', {
      integrated: dc, integration: 'main', range: { base: priv.baseCommit, head: dc }, reviewedHead: dc, checks: [{ name: 'test', exitCode: 0 }],
    });
    priv.decoy.commit('2026-11-02T02:00:00Z', [
      [dt.file, dt.raw],
      priv.decoy.receipt(`DEC-${idx}`, 'draft', 'claude:drafter', 'coordinator', '2026-11-02T02:00:00Z', { taskVersion: dt.version }),
      priv.decoy.receipt(`DEC-${idx}`, 'grill', 'codex:rev', 'coordinator', '2026-11-02T02:00:00Z', { taskVersion: dt.version, findings: [] }),
      priv.decoy.receipt(`DEC-${idx}`, 'po-decision', 'human:alice', 'po', '2026-11-02T02:00:00Z', { outcome: 'approve', taskVersion: dt.version, channel: 'ok' }),
      priv.decoy.receipt(`DEC-${idx}`, 'claim', 'codex:w1', 'implementer', '2026-11-02T02:00:00Z', { taskVersion: dt.version, branch: `hb/task/DEC-${idx}`, baseline: priv.baseCommit }),
      priv.decoy.receipt(`DEC-${idx}`, 'run', 'codex:w1', 'implementer', '2026-11-02T02:00:00Z', { run: `rd-${idx}`, head: dc, verdict: 'passed' }),
      priv.decoy.receipt(`DEC-${idx}`, 'review', 'claude:rev', 'coordinator', '2026-11-02T02:00:00Z', { base: priv.baseCommit, head: dc, findings: [] }),
      dv,
    ]);
    priv.decoy.commit('2026-11-02T03:00:00Z', [
      priv.decoy.receipt(`DEC-${idx}`, 'owner-decision', 'human:alice', 'owner', '2026-11-02T03:00:00Z', { outcome: 'accept', verify: dv[0], channel: 'ok' }),
    ]);
  }

  const snapshot = (dir) => fs.readdirSync(dir, { recursive: true, withFileTypes: true }).map((e) => {
    const file = path.join(e.parentPath, e.name);
    return [path.relative(dir, file), e.isFile() ? fs.readFileSync(file).toString('hex') : null];
  }).sort();

  const before = snapshot(priv.project);
  const refsBefore = gitRun(priv.project, ['for-each-ref']);

  const privJson = metricsJson(priv.project, '--since', '2026-11-02T00:00:00Z', '--until', '2026-11-03T00:00:00Z');
  const privText = metricsText(priv.project, '--since', '2026-11-02T00:00:00Z', '--until', '2026-11-03T00:00:00Z');

  assert.deepEqual(snapshot(priv.project), before, 'project state must be byte-identical before and after read');
  assert.equal(gitRun(priv.project, ['for-each-ref']), refsBefore, 'Git refs must be identical before and after read');

  const [pp] = privJson.projects;
  assert.ok(pp.coverage.ledger, 'ledger coverage must be reported');
  assert.equal(pp.coverage.ledger.route, 'private');
  assert.equal(findRow(pp.current, 'flow.throughput').value, 1);
  assert.match(privText, /^flow\.throughput \| Total, Size \| all tasks, [A-Za-z]+ \| 1 \| 1 \| 1 \| complete$/m);
  assert.match(privText, /^flow\.lead_time \| Total, Size \| all tasks, [A-Za-z]+ \| 7200000 \| 1 \| 1 \| complete$/m);

  // 2. Incomplete (shallow) history + backward committer timestamp + missing authority evidence
  const gaps = makeLedgerFixture('dod-gaps', {
    roleDefaults: { po: 'human:alice', owner: '', coordinator: 'claude:coord', implementer: 'pool:agents' },
  });
  const c0 = gaps.ledger.init('2026-11-01T00:00:00Z', { po: 'human:alice', owner: '', coordinator: 'claude:coord', implementer: 'pool:agents' });
  const gt = gaps.ledger.taskSpec('APP-1', { created_date: '2026-11-02 01:00', owner: '' });
  const gc = gaps.makeCodeCommit(gaps.baseCommit, 'gap-1');
  const gv = gaps.ledger.receipt('APP-1', 'verify', 'claude:coord', 'coordinator', '2026-11-02T02:00:00Z', {
    integrated: gc, integration: 'main', range: { base: gaps.baseCommit, head: gc }, reviewedHead: gc, checks: [{ name: 'test', exitCode: 0 }],
  });
  // Commit 1 at 02:00:00Z enters ACCEPTANCE with no owner named anywhere -> authority gap!
  const c1 = gaps.ledger.commit('2026-11-02T02:00:00Z', [
    [gt.file, gt.raw],
    gaps.ledger.receipt('APP-1', 'draft', 'claude:drafter', 'coordinator', '2026-11-02T02:00:00Z', { taskVersion: gt.version }),
    gaps.ledger.receipt('APP-1', 'grill', 'codex:rev', 'coordinator', '2026-11-02T02:00:00Z', { taskVersion: gt.version, findings: [] }),
    gaps.ledger.receipt('APP-1', 'po-decision', 'human:alice', 'po', '2026-11-02T02:00:00Z', { outcome: 'approve', taskVersion: gt.version, channel: 'ok' }),
    gaps.ledger.receipt('APP-1', 'claim', 'codex:w1', 'implementer', '2026-11-02T02:00:00Z', { taskVersion: gt.version, branch: 'hb/task/APP-1', baseline: gaps.baseCommit }),
    gaps.ledger.receipt('APP-1', 'run', 'codex:w1', 'implementer', '2026-11-02T02:00:00Z', { run: 'rg1', head: gc, verdict: 'passed' }),
    gaps.ledger.receipt('APP-1', 'review', 'claude:rev', 'coordinator', '2026-11-02T02:00:00Z', { base: gaps.baseCommit, head: gc, findings: [] }),
    gv,
  ]);
  // Commit 2 has backward committer timestamp (01:59:00Z < 02:00:00Z)
  gaps.ledger.commit('2026-11-02T01:59:00Z', [
    gaps.ledger.receipt('APP-1', 'heartbeat', 'codex:w1', 'implementer', '2026-11-02T01:59:00Z'),
  ]);
  // Mark c1 as a shallow boundary (simulating shallow clone missing c0)
  fs.writeFileSync(path.join(gaps.project, '.git', 'shallow'), `${c1}\n`);
  assert.notEqual(c0, c1);

  const gapReport = metricsJson(gaps.project, '--since', '2026-11-02T00:00:00Z', '--until', '2026-11-02T06:00:00Z').projects[0];
  assert.equal(gapReport.coverage.ledger.incompleteHistory, true);
  assert.equal(gapReport.coverage.ledger.backwardTimestamps, 1);
  assert.ok(gapReport.coverage.ledger.authorityGaps >= 1, 'missing owner on ACCEPTANCE must report authority gap');
  const accStage = findRow(gapReport.current, 'flow.stage_time', { stage: 'ACCEPTANCE' });
  assert.ok(accStage.value >= 0, 'backward timestamp must never produce negative stage duration');
  assert.equal(accStage.sourceCoverage, 'partial');
  const gapWait = findRow(gapReport.current, 'flow.human_decision_wait');
  assert.equal(gapWait.sourceCoverage, 'unavailable');

  // 3. Partial-clone missing blob stays strictly offline (no lazy fetch) and reports missingObjects gap
  const partial = makeLedgerFixture('dod-partial-clone');
  partial.ledger.init('2026-11-01T00:00:00Z');
  const mt = partial.ledger.taskSpec('APP-1', { created_date: '2026-11-02 01:00' });
  partial.ledger.commit('2026-11-02T01:00:00Z', [[mt.file, mt.raw]]);
  // Push ledger to origin bare repo, mark origin as promisor, and remove one task blob from local object store
  gitRun(partial.project, ['push', '-q', 'origin', `${partial.ledgerRef}:refs/heads/hb/backlog`]);
  gitRun(partial.project, ['config', 'core.repositoryformatversion', '1']);
  gitRun(partial.project, ['config', 'extensions.partialclone', 'origin']);
  gitRun(partial.project, ['config', 'remote.origin.promisor', 'true']);
  gitRun(partial.project, ['config', 'remote.origin.partialclonefilter', 'blob:none']);
  const blobOid = gitRun(partial.project, ['rev-parse', `${partial.ledgerRef}:${mt.file}`]);
  const blobFile = path.join(partial.project, '.git', 'objects', blobOid.slice(0, 2), blobOid.slice(2));
  fs.rmSync(blobFile);
  assert.equal(fs.existsSync(blobFile), false, 'blob removed locally before metrics read');

  const partialReport = metricsJson(partial.project, '--since', '2026-11-02T00:00:00Z', '--until', '2026-11-03T00:00:00Z').projects[0];
  assert.equal(fs.existsSync(blobFile), false, 'metrics must not lazy-fetch missing promisor blob');
  assert.ok(partialReport.coverage.ledger.missingObjects >= 1, 'missing local blob must be reported as a coverage gap');
});

// Review B1: a code recheck at a head the task branch dropped stays off the branch in the replay, as in live derivation.
test('replay judges a dropped recheck head by Git ancestry and reports a gap only when Git cannot answer', () => {
  function rewrittenBranch(name, recheckHead) {
    const f = makeLedgerFixture(name);
    f.ledger.init('2026-11-01T00:00:00Z');
    const t = f.ledger.taskSpec('APP-1', { created_date: '2026-11-02 00:00' });
    const a = f.makeCodeCommit(f.baseCommit, 'first-try');
    const b = f.makeCodeCommit(f.baseCommit, 'rewrite');
    f.ledger.commit('2026-11-02T00:00:00Z', [
      [t.file, t.raw],
      f.ledger.receipt('APP-1', 'draft', 'claude:drafter', 'coordinator', '2026-11-02T00:00:00Z', { taskVersion: t.version }),
      f.ledger.receipt('APP-1', 'grill', 'codex:rev', 'coordinator', '2026-11-02T00:00:00Z', { taskVersion: t.version, findings: [] }),
      f.ledger.receipt('APP-1', 'po-decision', 'human:alice', 'po', '2026-11-02T00:00:00Z', { outcome: 'approve', taskVersion: t.version, channel: 'ok' }),
      f.ledger.receipt('APP-1', 'claim', 'codex:w1', 'implementer', '2026-11-02T00:00:00Z', { taskVersion: t.version, branch: 'hb/task/APP-1', baseline: f.baseCommit }),
    ]);
    f.ledger.commit('2026-11-02T01:00:00Z', [
      f.ledger.receipt('APP-1', 'run', 'codex:w1', 'implementer', '2026-11-02T01:00:00Z', { run: 'ra', head: a, verdict: 'passed' }),
      f.ledger.receipt('APP-1', 'review', 'claude:rev', 'coordinator', '2026-11-02T01:00:00Z', { base: f.baseCommit, head: a, findings: [] }),
      f.ledger.receipt('APP-1', 'recheck', 'claude:rechecker', 'coordinator', '2026-11-02T01:00:00Z', {
        subject: 'code', head: recheckHead(a), branch: false, findings: [{ id: 'F1', severity: 'blocker', text: 'broken' }],
      }),
    ]);
    const v = f.ledger.receipt('APP-1', 'verify', 'claude:coord', 'coordinator', '2026-11-02T02:00:00Z', {
      integrated: b, integration: 'main', range: { base: f.baseCommit, head: b }, reviewedHead: b, checks: [{ name: 'test', exitCode: 0 }],
    });
    f.ledger.commit('2026-11-02T02:00:00Z', [
      f.ledger.receipt('APP-1', 'run', 'codex:w1', 'implementer', '2026-11-02T02:00:00Z', { run: 'rb', head: b, verdict: 'passed' }),
      f.ledger.receipt('APP-1', 'review', 'claude:rev', 'coordinator', '2026-11-02T02:00:00Z', { base: f.baseCommit, head: b, findings: [] }),
      v,
    ]);
    f.ledger.commit('2026-11-02T03:00:00Z', [
      f.ledger.receipt('APP-1', 'owner-decision', 'human:alice', 'owner', '2026-11-02T03:00:00Z', { outcome: 'accept', verify: v[0], channel: 'ok' }),
    ]);
    return metricsJson(f.project, '--since', '2026-11-02T00:00:00Z', '--until', '2026-11-03T00:00:00Z').projects[0];
  }

  const dropped = rewrittenBranch('b1-dropped-recheck', (a) => a);
  assert.equal(findRow(dropped.current, 'flow.throughput').value, 1);
  assert.equal(findRow(dropped.current, 'flow.wip', { stage: 'REVIEW' }).value, 0);
  assert.equal(dropped.coverage.ledger.branchFactGaps, 0);

  // A recheck head this checkout does not hold: ancestry is unknown, so the recorded branch: false decides and a gap shows.
  const unknown = rewrittenBranch('b1-unknown-recheck', () => 'f'.repeat(40));
  assert.equal(findRow(unknown.current, 'flow.throughput').value, 1);
  assert.ok(unknown.coverage.ledger.branchFactGaps >= 1, 'an unanswerable branch fact must be reported as a gap');
});

// Review R1: a task blob missing at a commit whose receipts need the historical owner is a coverage gap, not an abort.
test('a missing task blob at a commit with an appointment is a coverage gap, not an abort', () => {
  const f = makeLedgerFixture('r1-missing-blob-appointment');
  f.ledger.init('2026-11-01T00:00:00Z');
  const t1 = f.ledger.taskSpec('APP-1', { created_date: '2026-11-02 01:00' });
  // Commit 1 records the task file and an owner-backed appointment of claude:coord.
  f.ledger.commit('2026-11-02T02:00:00Z', [
    [t1.file, t1.raw],
    f.ledger.receipt('APP-1', 'appointment', 'human:alice', 'owner', '2026-11-02T02:00:00Z', {
      delegate: 'claude:coord', scope: 'APP-1', owner: 'human:alice', channel: 'chat: appointed',
    }),
  ]);
  // Commit 2 rewrites the task file (a new blob) and records the appointee's goal-fit, which asks for the owner at that commit.
  const t1b = f.ledger.taskSpec('APP-1', { created_date: '2026-11-02 01:00', paths: ['src/b.mjs'] });
  assert.notEqual(t1b.version, t1.version);
  f.ledger.commit('2026-11-02T03:00:00Z', [
    [t1.file, t1b.raw],
    f.ledger.receipt('APP-1', 'goal-fit', 'claude:coord', 'coordinator', '2026-11-02T03:00:00Z', {
      taskVersion: t1b.version, verdict: 'yes', reason: 'G1: fixture serves the flow measures',
    }),
  ]);
  // The commit-2 task blob is locally unavailable, as in a partial clone; the commit-1 blob stays readable.
  const blobOid = gitRun(f.project, ['rev-parse', `${f.ledgerRef}:${t1b.file}`]);
  const blobFile = path.join(f.project, '.git', 'objects', blobOid.slice(0, 2), blobOid.slice(2));
  fs.rmSync(blobFile);
  assert.equal(fs.existsSync(blobFile), false, 'blob removed locally before metrics read');

  const res = invoke(f.project, ['--json', '--since', '2026-11-02T00:00:00Z', '--until', '2026-11-03T00:00:00Z']);
  assert.equal(res.status, 0, `hb metrics must report a gap instead of aborting:\n${res.stderr}`);
  const [p] = JSON.parse(res.stdout).projects;
  assert.ok(p.coverage.ledger.missingObjects >= 1, 'the missing task blob must be reported as a coverage gap');
  assert.ok(p.current.rows.some((r) => r.measureId === 'flow.wip' && r.sourceCoverage === 'partial'),
    'the affected window must report partial flow coverage');
  // The unreadable commit itself is inside a recorded data-gap span, not silently treated as known.
  const at = BigInt(Date.parse('2026-11-02T03:00:00Z')) * 1_000_000n;
  const history = readLedgerHistory(f.project);
  assert.ok(history.dataGapSpans.some(([start, end]) => start <= at && (end === null || at < end)),
    'the commit with the unreadable task file must be inside a data-gap span');
});
