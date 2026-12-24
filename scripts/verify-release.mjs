import { execFileSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const repo = 'robertmeisner/hornbook';
const branch = 'codex/hornbook-delivery';
const sha = /^[a-f0-9]{40}$/;
const positive = n => Number.isSafeInteger(n) && n > 0;

function inputs(args) {
  const string = { type: 'string' };
  try {
    const { values } = parseArgs({ args, options: { run: string, delivery: string, main: string } });
    if (args.length === 6 && /^[1-9]\d*$/.test(values.run) && positive(Number(values.run))
        && sha.test(values.delivery) && sha.test(values.main)) return values;
  } catch { /* Never echo unrecognized arguments. */ }
  throw Error('usage: node scripts/verify-release.mjs --run <positive-id> --delivery <full-sha> --main <full-sha>');
}

function successful(item, label) {
  if (item?.status !== 'completed' || item.conclusion !== 'success') throw Error(`${label} did not complete successfully`);
}

export function verify(args, execute = execFileSync) {
  const { run, delivery, main } = inputs(args);
  function read(endpoint, ...flags) {
    try {
      return JSON.parse(execute('gh', ['api', '--hostname', 'github.com', '--method', 'GET', `repos/${repo}/${endpoint}`, ...flags],
        { encoding: 'utf8', stdio: 'pipe', windowsHide: true, timeout: 60000 }));
    } catch {
      throw Error(`cannot read ${endpoint} with authenticated gh on github.com`);
    }
  }
  function tips() {
    for (const [name, expected] of [['main', main], [branch, delivery]]) {
      if (read(`branches/${name}`)?.commit?.sha !== expected) throw Error(`${name} tip differs from expected SHA`);
    }
  }
  const endpoint = `actions/runs/${run}`;
  function currentAttempt() {
    const r = read(endpoint);
    if (r?.id !== Number(run)) throw Error('wrong run ID');
    if (r.repository?.full_name !== repo) throw Error('wrong repository');
    if (r.path !== '.github/workflows/ci.yml') throw Error('wrong workflow');
    if (r.event !== 'workflow_dispatch') throw Error('expected workflow_dispatch');
    if (r.head_branch !== branch) throw Error('wrong delivery branch');
    if (r.head_sha !== delivery) throw Error('wrong run SHA');
    if (!positive(r.run_attempt)) throw Error('invalid run attempt');
    successful(r, 'run');
    return r;
  }

  tips();
  // The first page includes file patches even with per_page=1. Filter before buffering.
  const comparison = read(`compare/${main}...${delivery}?per_page=1`,
    '--jq', '{status: .status, merge_base_commit: {sha: .merge_base_commit.sha}}');
  if (comparison?.status !== 'ahead' || comparison.merge_base_commit?.sha !== main) {
    throw Error('main must be an ancestor of a newer delivery commit');
  }
  const { run_attempt: attempt, run_started_at: startedAt } = currentAttempt();
  const started = Date.parse(startedAt);
  if (Number.isNaN(started)) throw Error('invalid run start time');
  const pages = read(`${endpoint}/attempts/${attempt}/jobs`, '--paginate', '--slurp');
  // Only full=true in ci.yml schedules all three platforms.
  const platforms = ['ubuntu-latest', 'windows-latest', 'macos-latest'];
  if (!Array.isArray(pages) || pages.some(p => !Array.isArray(p?.jobs) || !p.jobs.length)) throw Error('invalid jobs page');
  const jobs = pages.flatMap(p => p.jobs);
  // The workflow alone sets the number of parts: every platform needs parts 1 to n of the n the first job names.
  const totals = jobs.map(j => Number(/^test \([a-z]+-latest, [1-9]\d*\/([1-9]\d*)\)$/.exec(j?.name)?.[1]));
  if (totals.some(Number.isNaN)) throw Error('job name without a platform and part');
  if (jobs.length !== platforms.length * totals[0] || pages.some(p => p.total_count !== jobs.length)) throw Error('incomplete or inconsistent job coverage');
  const expected = new Set(platforms.flatMap(os => Array.from({ length: totals[0] }, (_, i) => `test (${os}, ${i + 1}/${totals[0]})`)));
  const ids = new Set();
  for (const job of jobs) {
    if (!positive(job?.id) || ids.has(job.id)) throw Error('invalid or duplicate job ID');
    ids.add(job.id);
    if (!expected.delete(job.name)) throw Error('unexpected or duplicate platform part');
    if (job.run_id !== Number(run) || job.run_attempt !== attempt) throw Error('wrong job run or attempt');
    if (job.head_sha !== delivery) throw Error('wrong job SHA');
    // Repeating only the failed jobs lists the others again under the new attempt number; their start time stays older.
    const jobStarted = Date.parse(job.started_at);
    if (Number.isNaN(jobStarted)) throw Error(`${job.name} has no readable start time`);
    if (jobStarted < started) throw Error(`${job.name} started before the current attempt`);
    successful(job, job.name);
    for (const name of ['npm test', 'smoke']) {
      const steps = Array.isArray(job.steps) ? job.steps.filter(s => s?.name === name) : [];
      if (steps.length !== 1) throw Error(`${job.name} missing or duplicate ${name}`);
      successful(steps[0], `${job.name} ${name}`);
    }
  }
  if (currentAttempt().run_attempt !== attempt) throw Error('run attempt changed');
  tips();
  return `eligible delivery=${delivery} main=${main} run=${run} attempt=${attempt}`;
}

// Node resolves links in import.meta.url but not in argv[1], so compare resolved paths; one that does not resolve is no direct start.
const isMain = () => { try { return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; } };
if (isMain()) {
  try {
    console.log(verify(process.argv.slice(2)));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
