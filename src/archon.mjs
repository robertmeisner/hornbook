import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { readActive, readLedger, releasePath, surfaceFiles, verifyReused } from './project.mjs';
import { installTool, toolInstalled, toolPath } from './tools.mjs';
import { exists, git, hashFile, readJson, run, writeJson } from './util.mjs';

function activeRelease(project) {
  const { release } = readActive(project);
  if (!release) throw new Error('no active harness in this project');
  return readJson(path.join(releasePath(project, release), 'release.json'));
}

export function archonEnv() {
  const found = run(process.platform === 'win32' ? 'where' : 'which', ['codex'], { allowFail: true }).stdout.split(/\r?\n/);
  const codex = found.find((l) => l.endsWith('.exe')) ?? found[0];
  return { ...process.env, DO_NOT_TRACK: '1', ...(codex ? { CODEX_BIN_PATH: codex.trim() } : {}) };
}

export function archonBin(project) {
  const { archon } = activeRelease(project).tools;
  if (!toolInstalled('archon', archon)) throw new Error('Archon is not installed; run: hb tools');
  return toolPath('archon', archon);
}

export async function installTools(project) {
  const release = activeRelease(project);
  const done = {};
  for (const [name, tool] of Object.entries(release.tools)) done[name] = await installTool(name, tool);
  if (done.archon) {
    run(done.archon, ['provider', 'add', release.archon.provider], { env: archonEnv(), cwd: project });
  }
  return done;
}

const archonJson = (project, args) => JSON.parse(run(archonBin(project), [...args, '--json'], { env: archonEnv(), cwd: project }).stdout);

// The event log and a host-side hash check decide the verdict, not the agent-writable worktree.
export function verifyRun(project, runId, workflow) {
  const release = activeRelease(project);
  const required = release.gates[workflow] ?? [];
  const detail = archonJson(project, ['workflow', 'get', runId, '--verbose']);
  const states = Object.fromEntries((detail.nodes ?? []).map((n) => [n.nodeId, n.state]));
  const problems = required.filter((g) => states[g] !== 'completed').map((g) => `gate ${g} is ${states[g] ?? 'absent'}`);
  if (!required.length) problems.push('workflow has no declared gates');
  const ledger = readLedger(project);
  const wt = detail.working_path;
  if (wt && exists(wt)) {
    for (const [f, h] of Object.entries({ ...ledger.files, ...ledger.preexisting })) {
      const file = path.join(wt, f);
      if (!exists(file) || hashFile(file) !== h) problems.push(`surface changed in run: ${f}`);
    }
    for (const f of surfaceFiles(wt, ledger)) if (!ledger.files[f] && !ledger.preexisting?.[f]) problems.push(`surface changed in run: ${f}`);
  } else problems.push(`worktree ${wt} is gone; surfaces not verified`);
  problems.push(...verifyReused(ledger));
  const logs = path.dirname(detail.transcript_path ?? '');
  const artifacts = path.join(path.dirname(logs), 'artifacts', 'runs', runId);
  const meta = detail.metadata ?? {};
  const record = {
    run: runId, workflow, status: detail.status, verdict: detail.status === 'paused' ? 'paused' : problems.length || detail.status !== 'completed' ? 'blocked' : 'passed',
    artifacts: exists(artifacts) ? artifacts : null,
    problems, gates: Object.fromEntries(required.map((g) => [g, states[g] ?? 'absent'])), nodes: states,
    baseline: detail.checkout_baseline?.commit ?? null, workingPath: wt,
    provenance: readJson(path.join(artifacts, 'provenance.json'), null),
    checks: readJson(path.join(artifacts, 'checks.json'), null),
    tokens: { input: meta.total_tokens_in ?? null, output: meta.total_tokens_out ?? null, source: 'archon recorded totals; completeness unknown' },
    costUsd: null, startedAt: detail.started_at, completedAt: detail.completed_at,
  };
  if (exists(artifacts)) writeJson(path.join(artifacts, 'run-record.json'), record);
  fs.appendFileSync(path.join(project, '.harness/runs.jsonl'), `${JSON.stringify({ run: runId, workflow, verdict: record.verdict, release: release.id, at: detail.completed_at })}\n`);
  return record;
}

const taskScript = (project, args, opts = {}) => {
  const res = run(process.execPath, [path.join(project, '.harness/bin/task.mjs'), ...args], { cwd: project, allowFail: true, ...opts });
  if (!res.ok) throw new Error(`task ${args[0]}: ${res.stderr.trim()}`);
  return args.includes('--json') ? JSON.parse(res.stdout) : res.stdout;
};

// The run message for a backlog task: its normative content and the batch baseline the review must cover.
function taskMessage(show, status, extra) {
  const s = show.sections;
  const list = (items) => items.map((i, n) => `${n + 1}. ${i.text}`).join('\n');
  return [`Backlog task ${show.id} (version ${show.version.slice(0, 12)}): ${show.meta.title}`,
    `Batch baseline: ${status.batchBaseline}`, `Outcome:\n${s.description}`, `Scope:\n${s.scope}`, `Excluded:\n${s.excluded}`,
    `Acceptance criteria:\n${list(s.acceptance)}`, `Definition of done:\n${list(s.dod)}`, `Plan:\n${s.plan}`, extra ? `Coordinator notes: ${extra}` : ''].filter(Boolean).join('\n\n');
}

export async function runWorkflow(project, workflow, message, { branch, noWorktree, task, actor } = {}) {
  const bin = archonBin(project);
  const before = new Set(archonJson(project, ['workflow', 'runs']).runs.map((r) => r.id));
  let base = git(project, 'branch', '--show-current').stdout.trim();
  if (task && workflow === 'harness-task') {
    const status = taskScript(project, ['status', task, '--json']);
    if (!status.claim || status.claim.actor.id !== actor) throw new Error(`${task} must be claimed by ${actor} before a run (claim: ${status.claim?.actor.id ?? 'none'})`);
    message = taskMessage(taskScript(project, ['show', task, '--json']), status, message);
    base = `hb/task/${task}`;
  } else if (task) message = `${task} ${message ?? ''}`.trim();
  const where = noWorktree ? ['--no-worktree'] : ['--branch', branch ?? `hb/${workflow}-${Date.now()}`, '--base', base];
  const log = path.join(project, '.harness', `last-run-${process.pid}.log`);
  let runId = null;
  const code = await new Promise((resolve, reject) => {
    const child = spawn(bin, ['workflow', 'run', workflow, ...where, message], { cwd: project, env: archonEnv(), stdio: ['ignore', 'pipe', 'pipe'] });
    const out = fs.createWriteStream(log);
    const tail = (d) => {
      out.write(d);
      // This process's own run id, so concurrent runs of one workflow are never confused.
      runId ??= d.toString().match(/logs[\\/]([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl/)?.[1] ?? null;
      for (const line of d.toString().split('\n')) if (/^\[[\w-]+\] (Started|Completed|Failed|Skipped)/.test(line)) console.log(line);
    };
    child.stdout.on('data', tail);
    child.stderr.on('data', tail);
    child.on('error', reject);
    child.on('close', resolve);
  });
  const candidates = archonJson(project, ['workflow', 'runs']).runs.filter((r) => !before.has(r.id) && r.workflow_name === workflow);
  const id = runId ?? (candidates.length === 1 ? candidates[0].id : null);
  if (!id) throw new Error(`cannot tell which run this was (${candidates.length} new runs); see ${log}`);
  await settle(project, id);
  const record = verifyRun(project, id, workflow);
  const recorded = task && record.status !== 'paused' ? recordRun(project, record, actor) : null;
  return { ...record, exitCode: code, recorded };
}

// The CLI can exit before the run's final status is written; wait briefly for a settled status.
async function settle(project, runId, ms = 60000) {
  const end = Date.now() + ms;
  for (;;) {
    const { status } = archonJson(project, ['workflow', 'get', runId]);
    if (!['running', 'pending', 'queued'].includes(status) || Date.now() > end) return status;
    await new Promise((r) => setTimeout(r, 2000));
  }
}

// Re-checks a run after a decision, then records its receipts on the ledger.
export async function checkRun(project, runId, actor) {
  await settle(project, runId);
  const detail = archonJson(project, ['workflow', 'get', runId]);
  const record = verifyRun(project, runId, detail.workflow_name);
  return { ...record, recorded: record.status === 'paused' ? null : recordRun(project, record, actor) };
}

const nodeActor = (record, node, n) => ({
  kind: 'workflow-node', id: `archon:${record.run}:${node}`, host: record.provenance?.provider ?? 'unknown',
  model: record.provenance?.requestedModel ?? 'unknown', session: n ? `${record.run}:${node}:${n}` : `${record.run}:${node}`,
});

// Builds one batch of receipts from the run's artifacts; the task script writes it in one idempotent commit.
function recordRun(project, record, actor) {
  if (!actor) throw new Error('name the recording actor with --as');
  const artifacts = record.artifacts;
  const provenance = record.provenance;
  if (!artifacts || !provenance) return { skipped: 'run has no artifacts' };
  const message = provenance.task ?? '';
  const id = message.match(/^Backlog task (\S+)/)?.[1] ?? message.trim().split(/\s+/)[0];
  const batch = { message: `Record ${record.workflow} run ${record.run.slice(0, 8)} for ${id}`, receipts: [] };
  const base = { task: id, run: record.run };
  if (record.workflow === 'harness-task') {
    const status = taskScript(project, ['status', id, '--json']);
    const wt = record.workingPath;
    const head = wt && exists(wt) ? git(wt, 'rev-parse', 'HEAD').stdout.trim() : null;
    batch.receipts.push({ ...base, type: 'run', node: 'run', actor: { kind: 'agent', id: actor, host: 'hb', model: 'none', session: record.run }, role: 'coordinator',
      release: provenance.release, checkout_baseline: provenance.baseline, head, tree: head ? git(wt, 'rev-parse', `${head}^{tree}`).stdout.trim() : null,
      verdict: record.verdict, claimant: status.claim?.actor.id ?? null, implementers: [`archon:${record.run}:implement`, `archon:${record.run}:fix`] });
    const dir = path.join(artifacts, 'reviews');
    const reviews = exists(dir) ? fs.readdirSync(dir).sort().map((f) => readJson(path.join(dir, f))) : [];
    reviews.forEach((r, i) => {
      const common = { ...base, node: `review-${r.n}`, actor: nodeActor(record, 'review', r.n), role: 'reviewer', head: r.head, tree: r.tree, verdict: r.verdict, findings: r.findings };
      batch.receipts.push(i === 0 ? { ...common, type: 'review', base: status.batchBaseline } : { ...common, type: 'recheck', subject: 'code' });
    });
  } else if (record.workflow === 'harness-groom') {
    if (record.status !== 'completed') return { skipped: `run ${record.status}; nothing recorded` };
    const task = readJson(path.join(artifacts, 'task.json'));
    const round = readJson(path.join(artifacts, 'round/round.json'));
    const decision = readJson(path.join(artifacts, 'decision.json'));
    batch.proposal = { task: id, expectVersion: task.version, content: fs.readFileSync(path.join(artifacts, 'proposal.md'), 'utf8'), run: record.run, node: 'draft', actor: nodeActor(record, 'draft') };
    for (const node of ['grill-structure', 'grill-risk']) {
      const g = readJson(path.join(artifacts, 'round', `${node}.json`));
      batch.receipts.push({ ...base, type: 'grill', node, actor: nodeActor(record, node), role: 'reviewer', taskVersion: g.version, findings: g.findings, round: g.round });
    }
    const words = decision.text ?? decision.comment ?? '';
    batch.receipts.push({ ...base, type: 'po-decision', node: 'po-decision', role: 'po', taskVersion: round.version,
      actor: { kind: 'human', id: task.meta.po, host: 'human', model: 'none', session: `${record.run}:po-decision` },
      outcome: decision.decision === 'approve' ? 'approve' : 'decline', channel: `Archon run ${record.run} approval node po-decision: "${words}"` });
  } else return { skipped: `${record.workflow} records no backlog receipts` };
  const file = path.join(artifacts, 'receipts-batch.json');
  writeJson(file, batch);
  taskScript(project, ['record-batch', '--file', file, '--as', actor, '--json']);
  return { task: id, receipts: batch.receipts.length + (batch.proposal ? 1 : 0), status: taskScript(project, ['status', id, '--json']).stage };
}

export function serve(project, port) {
  return new Promise((resolve) => {
    const child = spawn(archonBin(project), ['serve', ...(port ? ['--port', String(port)] : [])], { cwd: project, env: archonEnv(), stdio: 'inherit' });
    child.on('close', resolve);
  });
}
