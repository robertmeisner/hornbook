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
    run: runId, workflow, status: detail.status, verdict: problems.length || detail.status !== 'completed' ? 'blocked' : 'passed',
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

export async function runWorkflow(project, workflow, message, { branch, noWorktree } = {}) {
  const bin = archonBin(project);
  const before = new Set(archonJson(project, ['workflow', 'runs']).runs.map((r) => r.id));
  const base = git(project, 'branch', '--show-current').stdout.trim();
  const where = noWorktree ? ['--no-worktree'] : ['--branch', branch ?? `hb/${workflow}-${Date.now()}`, '--base', base];
  const log = path.join(project, '.harness', `last-run.log`);
  const code = await new Promise((resolve, reject) => {
    const child = spawn(bin, ['workflow', 'run', workflow, ...where, message], { cwd: project, env: archonEnv(), stdio: ['ignore', 'pipe', 'pipe'] });
    const out = fs.createWriteStream(log);
    const tail = (d) => {
      out.write(d);
      for (const line of d.toString().split('\n')) if (/^\[[\w-]+\] (Started|Completed|Failed|Skipped)/.test(line)) console.log(line);
    };
    child.stdout.on('data', tail);
    child.stderr.on('data', tail);
    child.on('error', reject);
    child.on('close', resolve);
  });
  const run_ = archonJson(project, ['workflow', 'runs']).runs.find((r) => !before.has(r.id) && r.workflow_name === workflow);
  if (!run_) throw new Error(`no run recorded; see ${log}`);
  const record = verifyRun(project, run_.id, workflow);
  return { ...record, exitCode: code };
}

export function serve(project, port) {
  return new Promise((resolve) => {
    const child = spawn(archonBin(project), ['serve', ...(port ? ['--port', String(port)] : [])], { cwd: project, env: archonEnv(), stdio: 'inherit' });
    child.on('close', resolve);
  });
}
