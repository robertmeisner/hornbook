// Behaviour probes: facts learned about Jev, DeepSeek and Archon, the small checks that re-test them, and the local
// history of every attempt. A fact that no longer holds is reported as a changed finding, never as a test failure;
// a probe that cannot answer is an error or a refusal and exits 1. Every service, process, clock and balance call goes
// through the context, so tests run offline with stub services.
import fs from 'node:fs';
import os from 'node:os';
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { operatorCli, registeredProject, refusal, workflowArgs } from './archon-cli.mjs';
import { activeRelease, archonBin } from './archon.mjs';
import { runWorkflow } from './run-start.mjs';
import { workflowSteps } from './run-effort.mjs';
import { callJev, JEV_MODEL, MAX_REQUEST_CHARS, requestSize } from '../components/backlog/lib/jev.mjs';
import { parseNodes } from './models.mjs';
import { assertStoreSeparate, lockPath, manifestPath, statePath } from './names.mjs';
import { copyTree, exists, readJson, storeDir, unlockFolders, userHome, writeJson } from './util.mjs';
import { builderRoot, compiled, startEnv } from './identity.mjs';

export const HISTORY_FILE = 'probe-history.jsonl';
export const DEEPSEEK_MODEL = 'deepseek-flash';
export const DEEPSEEK_CAP_USD = 5;
export const REMINDER_DAYS = 7;
export const SERVICES = ['archon', 'jev', 'deepseek'];

const ARCHON_VERSION = '0.13.2';

// What the harness knows about each service, and what a probe expects to observe while it still holds. docs/findings.md
// carries the same rows; a test keeps the two in step both ways.
export const FINDINGS = [
  {
    id: 'F-JEV-1', service: 'jev', version: 'jev-1.14.0',
    evidence: 'recorded run 88926e75: accepted dispositions at probability 0.93 and 0.86',
    probes: ['jev-adjudication'],
    expected: 'd0 and d1 are selected accepted with probability at least 0.8',
  },
  {
    id: 'F-JEV-2', service: 'jev', version: 'jev-1.14.0',
    evidence: 'recorded run 88926e75: c0 and c1 needs_review false at 0.63 and 0.67; 2026-12-17 probe: c0 needs_review true at 0.75, c1 selected true at 0.85',
    probes: ['jev-adjudication'],
    expected: 'c0 and c1 each answer true or false, and neither is selected false',
  },
  {
    id: 'F-JEV-3', service: 'jev', version: 'jev-1.14.0',
    evidence: 'DH-99 acceptance answer: 1 of 16 criteria selected',
    probes: ['jev-acceptance'],
    expected: 'at most 2 of 16 m questions are selected and at most 2 answer false',
  },
  {
    id: 'F-JEV-4', service: 'jev', version: 'jev-1.14.0',
    evidence: 'recorded run 88926e75 and the DH-98 acceptance answer name their model',
    probes: ['jev-adjudication', 'jev-acceptance'],
    expected: 'each answer reports a non-empty model',
  },
  {
    id: 'F-DS-1', service: 'deepseek', version: 'deepseek-flash',
    evidence: 'run ddb31044: a scratch groom completed with every AI node on deepseek-flash, about US$0.01',
    probes: ['deepseek-groom'],
    expected: 'hornbook-groom completes and every AI binding is claude/deepseek-flash',
  },
  {
    id: 'F-DS-2', service: 'deepseek', version: 'deepseek-flash',
    evidence: 'a review on deepseek-flash found a defect planted in the reviewed commit',
    probes: ['deepseek-review'],
    expected: 'a finding in review.json names src/wrong.mjs',
  },
  {
    id: 'F-DS-3', service: 'deepseek', version: 'deepseek-flash',
    evidence: 'run 96080a6c: the Claude CLI reported 54.39 USD for a DeepSeek run whose recorded tokens DeepSeek prices at about 0.46 to 0.93 USD',
    probes: ['deepseek-groom', 'deepseek-review'],
    expected: "the run record's costUsd is positive and below its Claude CLI estimate",
  },
  {
    id: 'F-ARCHON-1', service: 'archon', version: ARCHON_VERSION,
    evidence: 'a bash step names env, baseUrl and apiKey under workflow run --dry-run --json --exec-code',
    probes: ['archon-ignored-keys'],
    expected: 'the dry run warns env, baseUrl and apiKey are ignored and prints the process ANTHROPIC_BASE_URL only when it is set',
  },
  {
    id: 'F-ARCHON-2', service: 'archon', version: ARCHON_VERSION,
    evidence: 'a loop node names context.resume under validate workflows',
    probes: ['archon-context-resume'],
    expected: "validate workflows exits 1 with 'context.resume' is only supported on command and prompt nodes",
  },
  {
    id: 'F-ARCHON-3', service: 'archon', version: '0.21.2',
    evidence: 'a foreground sleep 60 run under --no-worktree, once listed as running, is cancelled from a second process: 0.21.2 and 0.20.2 stop it, 0.19.0 refuses',
    probes: ['archon-cancel'],
    expected: 'from 0.20 on workflow cancel stops the running run, which is then listed as cancelled; before 0.20 it says cannot be stopped from here and the run goes on',
  },
  {
    id: 'F-ARCHON-4', service: 'archon', version: ARCHON_VERSION,
    evidence: 'validate workflows in an empty repository and home',
    probes: ['archon-default-assistant'],
    expected: "validate workflows exits 1 with No default provider: set 'defaultAssistant'",
  },
];

export const finding = (id) => {
  const found = FINDINGS.find((f) => f.id === id);
  if (!found) throw new Error(`unknown finding ${id}`);
  return found;
};

// A probe that needs the paid service reports its request count and high estimate before it asks anything; one that
// cannot run refuses with the cause instead of failing the run.
export class ProbeRefusal extends Error {}

export const PROBES = [
  {
    id: 'archon-ignored-keys', service: 'archon', paid: false, findings: ['F-ARCHON-1'],
    expected: 'the dry run warns env, baseUrl and apiKey are ignored and prints the process ANTHROPIC_BASE_URL only when it is set',
    run: archonIgnoredKeys,
  },
  {
    id: 'archon-context-resume', service: 'archon', paid: false, findings: ['F-ARCHON-2'],
    expected: "validate workflows exits 1 with 'context.resume' is only supported on command and prompt nodes",
    run: archonContextResume,
  },
  {
    id: 'archon-cancel', service: 'archon', paid: false, findings: ['F-ARCHON-3'],
    expected: 'from 0.20 on workflow cancel stops the running run, which is then listed as cancelled; before 0.20 it says cannot be stopped from here and the run goes on',
    run: archonCancel,
  },
  {
    id: 'archon-default-assistant', service: 'archon', paid: false, findings: ['F-ARCHON-4'],
    expected: "validate workflows exits 1 with No default provider: set 'defaultAssistant'",
    run: archonDefaultAssistant,
  },
  {
    id: 'jev-adjudication', service: 'jev', paid: true, findings: ['F-JEV-1', 'F-JEV-2', 'F-JEV-4'],
    expected: 'd0 and d1 selected accepted at or above 0.8, c0 and c1 answered true or false and neither selected false, and a reported model',
    fixture: 'jev-adjudication.json', requests: 1, run: jevAdjudication,
  },
  {
    id: 'jev-acceptance', service: 'jev', paid: true, findings: ['F-JEV-3', 'F-JEV-4'],
    expected: 'at most 2 of 16 m questions selected, at most 2 answer false, and a reported model',
    fixture: 'jev-acceptance.json', requests: 1, run: jevAcceptance,
  },
  {
    id: 'deepseek-groom', service: 'deepseek', paid: true, findings: ['F-DS-1', 'F-DS-3'],
    expected: "hornbook-groom completes with every AI binding claude/deepseek-flash and the run record's costUsd is positive and below its Claude CLI estimate",
    workflow: 'hornbook-groom', requests: 1, estimateUsd: 0.05, run: deepseekGroom,
  },
  {
    id: 'deepseek-review', service: 'deepseek', paid: true, findings: ['F-DS-2', 'F-DS-3'],
    expected: "a review of probe-review finds src/wrong.mjs and the run record's costUsd is positive and below its Claude CLI estimate",
    workflow: 'probe-review', requests: 1, estimateUsd: 0.25, run: deepseekReview,
  },
];

// No flag runs the free probes. --paid runs every paid probe; --only names exactly the probes to run, and --paid with
// --only keeps the paid ones among them. An unknown id refuses the whole selection, naming it.
export function selectProbes({ only, paid = false } = {}) {
  if (only !== undefined) {
    const ids = String(only).split(',').map((s) => s.trim()).filter(Boolean);
    if (!ids.length) throw new Error('--only names no probe');
    const unknown = ids.filter((id) => !PROBES.some((p) => p.id === id));
    if (unknown.length) throw new Error(`unknown probe: ${unknown.join(', ')}`);
    const chosen = [...new Set(ids)].map((id) => PROBES.find((p) => p.id === id));
    return paid ? chosen.filter((p) => p.paid) : chosen;
  }
  return paid ? PROBES.filter((p) => p.paid) : PROBES.filter((p) => !p.paid);
}

// --- history -------------------------------------------------------------------------------------

export const historyFile = (project) => statePath(project, HISTORY_FILE);

// A line that is not a JSON object is corrupt and skipped, the way an interrupted write leaves one.
export function readHistory(project) {
  const file = historyFile(project);
  if (!exists(file)) return [];
  const records = [];
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const record = JSON.parse(line);
      if (record && typeof record === 'object' && !Array.isArray(record)) records.push(record);
    } catch { /* corrupt line */ }
  }
  return records;
}

export function appendHistory(project, record) {
  const file = historyFile(project);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, `${JSON.stringify(record)}\n`);
}

export function lastByService(history) {
  const last = {};
  for (const record of history) if (record?.service) last[record.service] = record;
  return last;
}

// The last observation a fact is compared against: a probe that answered, not a refusal or an error.
export function lastSuccessful(history, service) {
  return history.filter((r) => r?.service === service && ['unchanged', 'changed'].includes(r.result)).at(-1) ?? null;
}

// A refusal or a run that could not answer is still printed, so the record says clearly why.
const failedRecord = (result, detail) => result === 'refused' ? `refused: ${detail}` : `error: ${detail}`;

export function probeStatus(project, { history = readHistory(project) } = {}) {
  const last = lastByService(history);
  return Object.fromEntries(SERVICES.map((service) => [service, last[service]
    ? { time: last[service].time, version: last[service].version ?? null, result: last[service].result }
    : null]));
}

export function probeReminder(project, { now = () => new Date(), history = readHistory(project) } = {}) {
  const last = lastSuccessful(history, 'deepseek');
  const due = !last || now().getTime() - Date.parse(last.time) > REMINDER_DAYS * 86_400_000;
  return due
    ? `probe due: ${last ? `the last successful DeepSeek observation was ${last.time}` : 'no successful DeepSeek observation is recorded'}; run hb probe --only deepseek-groom,deepseek-review --paid`
    : null;
}

// The positive balance differences this project recorded in the current local calendar month.
export function monthSpend(history, now = new Date()) {
  const year = now.getFullYear();
  const month = now.getMonth();
  let total = 0;
  for (const record of history) {
    if (record?.service !== 'deepseek' || typeof record.balanceDifference !== 'number' || !(record.balanceDifference > 0)) continue;
    const at = new Date(record.time);
    if (Number.isNaN(at.getTime()) || at.getFullYear() !== year || at.getMonth() !== month) continue;
    total += record.balanceDifference;
  }
  return round(total);
}

const round = (n) => Math.round(n * 1e6) / 1e6;

// --- runner --------------------------------------------------------------------------------------

const check = (id, ok, observed) => ({ finding: id, ok, expected: finding(id).expected, observed });

// One attempt, exactly one history line: the record keeps time, probe, service, version, result, detail, request
// count and, for DeepSeek, the balance before, after and difference. The findings' checks are returned for printing.
export async function runProbe(probe, ctx) {
  try {
    return await observe(probe, ctx);
  } finally {
    // Archon 0.20.2 keeps a run's workflow files in read-only folders, which nobody can delete a file from.
    try { if (ctx.runDir && exists(ctx.runDir)) unlockFolders(ctx.runDir); } catch (e) { ctx.print(`probe: ${ctx.runDir} may keep read-only folders: ${e.message}`); }
  }
}

async function observe(probe, ctx) {
  const time = ctx.now().toISOString();
  const base = { time, probe: probe.id, service: probe.service };
  const balanceFields = (source) => {
    const out = {};
    for (const key of ['balanceBefore', 'balanceAfter', 'balanceDifference']) if (source?.[key] !== undefined) out[key] = source[key];
    return out;
  };
  let outcome;
  try {
    outcome = await probe.run(ctx);
    if (!outcome || !Array.isArray(outcome.checks)) throw new Error(`${probe.id} returned no checks`);
  } catch (e) {
    const refused = e instanceof ProbeRefusal;
    const record = {
      ...base,
      version: e.version ?? (probe.service === 'deepseek' ? DEEPSEEK_MODEL : null),
      result: refused ? 'refused' : 'error',
      detail: failedRecord(refused ? 'refused' : 'error', String(e?.message ?? e).split('\n')[0]),
      requests: e.requests ?? 0,
      ...balanceFields(e),
    };
    appendHistory(ctx.project, record);
    return { record, checks: [] };
  }
  const checks = outcome.checks;
  const failed = checks.filter((c) => !c.ok);
  const record = {
    ...base,
    version: outcome.version ?? null,
    result: failed.length ? 'changed' : 'unchanged',
    detail: failed.length
      ? failed.map((c) => `${c.finding}: expected ${c.expected}; observed ${c.observed}`).join('; ')
      : outcome.detail ?? `${checks.length} check(s) unchanged`,
    requests: outcome.requests ?? 0,
    ...balanceFields(outcome),
  };
  appendHistory(ctx.project, record);
  return { record, checks };
}

// A Jev answer that names a model other than the last successful one runs the other Jev probe once in the same
// invocation, even when --only named one. This is the only automatic Jev path; nothing else runs paid probes unasked.
export async function runProbes(probes, ctx) {
  const before = lastSuccessful(readHistory(ctx.project), 'jev');
  const results = [];
  const ran = new Set();
  for (const probe of probes) {
    results.push(await runProbe(probe, ctx));
    ran.add(probe.id);
  }
  const different = results.find((r) => r.record.service === 'jev' && r.record.version && before?.version && r.record.version !== before.version);
  if (different) {
    for (const probe of PROBES.filter((p) => p.service === 'jev' && !ran.has(p.id))) {
      ctx.print(`Jev answered with ${different.record.version} after ${before.version}; running ${probe.id}`);
      results.push(await runProbe(probe, ctx));
      ran.add(probe.id);
    }
  }
  return results;
}

export const probeExit = (results) => (results.some((r) => ['error', 'refused'].includes(r.record.result)) ? 1 : 0);

export function printRecord(result, print = console.log) {
  const { record, checks } = result;
  print(`${record.probe}: ${record.result}${record.version ? ` (${record.version})` : ''}`);
  for (const failed of checks.filter((c) => !c.ok)) {
    print(`finding changed: ${failed.finding}`);
    print(`  expected: ${failed.expected}`);
    print(`  observed: ${failed.observed}`);
    print('  for the maintainers of Hornbook, who file it there with hb task new; any other project has nothing to do');
  }
  if (['error', 'refused'].includes(record.result)) print(`  cause: ${record.detail}`);
}

export const registry = () => ({
  findings: FINDINGS.map((f) => ({ ...f })),
  probes: PROBES.map(({ run, ...probe }) => ({ ...probe })),
});

// --- context -------------------------------------------------------------------------------------

const SECRET_KEYS = ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN', 'DEEPSEEK_API_KEY'];

const stampOf = (date) => date.toISOString().replace(/[:.]/g, '-');

function fixtureRoot(project) {
  const here = path.join(builderRoot, 'test', 'fixtures', 'probe');
  if (exists(here)) return here;
  const there = path.join(project, 'test', 'fixtures', 'probe');
  return exists(there) ? there : null;
}

function archonPin(project) {
  try { return activeRelease(project).components?.archon?.version ?? null; } catch { /* no active release */ }
  try { return readJson(lockPath(project), {}).components?.archon?.version ?? null; } catch { return null; }
}

// The limit every probe subprocess is ended at: the Archon calls, the fixture git calls and the detached spawn at 60 s
// (the hb calls keep their own 600 s). HB_PROBE_TIMEOUT_MS shortens it for a test, so a test waits no production limit; the fixture git calls keep 60 s.
const PROBE_TIMEOUT_MS = 60_000;
export function probeTimeout(env = process.env) {
  const raw = env.HB_PROBE_TIMEOUT_MS;
  if (raw === undefined || raw === '') return PROBE_TIMEOUT_MS;
  if (!/^[1-9]\d*$/.test(raw)) throw new Error(`HB_PROBE_TIMEOUT_MS must be a positive whole number of milliseconds, not "${raw}"`);
  return Number(raw);
}

// One fixture git call, ended at the limit; an overrun is a failed probe that names the limit. A shortened
// HB_PROBE_TIMEOUT_MS does not bind it: the fixture is setup, and a loaded machine must not end it before the probe runs.
function fixtureGit(env, dir, ...args) {
  const timeout = Math.max(probeTimeout(env), PROBE_TIMEOUT_MS);
  const res = spawnSync('git', args, { cwd: dir, encoding: 'utf8', windowsHide: true, timeout });
  if (res.error?.code === 'ETIMEDOUT') throw new Error(`git ${args.join(' ')} in the probe fixture ran past its limit of ${timeout} ms`);
  return res;
}

function gitRepo(env, dir) {
  fixtureGit(env, dir, 'init', '-q', '-b', 'main');
  fixtureGit(env, dir, 'add', '-A');
  fixtureGit(env, dir, '-c', 'user.name=probe', '-c', 'user.email=probe@example.invalid', 'commit', '-q', '-m', 'probe fixture');
}

function firstLines(text, n = 1) {
  return String(text ?? '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean).slice(0, n).join(' | ');
}

export function createScratchProject(probeId, { home, root = os.tmpdir() }) {
  const dir = path.join(root, `hb-probe-${randomBytes(12).toString('hex')}`, probeId, 'project');
  assertStoreSeparate(dir, home);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function createContext(project, options = {}) {
  const env = options.env ?? process.env;
  const now = options.now ?? (() => new Date());
  const print = options.print ?? ((line) => console.log(line));
  const root = options.probeRoot ?? env.HB_PROBE_ROOT ?? path.join(storeDir(env), 'probe');
  const runDir = options.runDir ?? path.join(root, stampOf(now()));
  const fixtures = options.fixtureRoot ?? fixtureRoot(project);
  const overrides = options.services ?? {};
  const work = (probeId, name = '') => {
    assertStoreSeparate(project, userHome(env));
    const dir = path.join(runDir, probeId, name);
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  };
  const fixturePath = (...parts) => {
    if (!fixtures) throw new Error('the probe fixtures are missing: run hb probe from the hb checkout');
    return path.join(fixtures, ...parts);
  };
  const home = userHome(env);
  const under = (dir) => path.resolve(dir).startsWith(path.resolve(root) + path.sep) && path.resolve(dir) !== path.resolve(home);

  // Archon: an isolated home for every probe, no model key, and the binary the project pins or HB_TEST_ARCHON names.
  let version;
  const archonCommand = () => {
    const custom = env.HB_TEST_ARCHON;
    if (custom && /\.(?:mjs|cjs|js)$/.test(custom)) return [process.execPath, custom];
    if (custom) return [custom];
    try { return [archonBin(project)]; } catch { return ['archon']; }
  };
  const archonEnv = (probeId) => {
    const dir = work(probeId, 'home');
    if (!under(dir)) throw new Error(`refusing to run Archon outside the probe root: ${dir}`);
    const isolated = { ...env, ARCHON_HOME: dir, HOME: dir, USERPROFILE: dir, DO_NOT_TRACK: '1' };
    for (const key of SECRET_KEYS) delete isolated[key];
    return isolated;
  };
  const archon = overrides.archon ?? {};
  const archonRun = archon.run ?? ((probeId, args, { cwd, timeout = probeTimeout(env) } = {}) => {
    const [cmd, ...pre] = archonCommand();
    const res = spawnSync(cmd, [...pre, ...args], { cwd, env: archonEnv(probeId), ...startEnv(archonEnv(probeId), { script: pre.length > 0 }), encoding: 'utf8', timeout, windowsHide: true });
    if (res.error?.code === 'ETIMEDOUT') throw new Error(`${cmd} ${args.join(' ')} ran past its limit of ${timeout} ms, so it was ended`);
    return { status: res.status, stdout: res.stdout ?? '', stderr: res.stderr ?? '', output: `${res.stdout ?? ''}${res.stderr ?? ''}`, error: res.error };
  });
  const archonVersion = archon.version ?? (() => {
    if (version !== undefined) return version;
    const res = archonRun('archon-version', ['--version'], { cwd: work('archon-version'), timeout: Math.min(30_000, probeTimeout(env)) });
    version = (res.output.match(/(\d+\.\d+\.\d+)/)?.[1]) ?? archonPin(project) ?? (firstLines(res.output) || null);
    return version;
  });
  const archonSpawn = archon.spawn ?? ((probeId, args, { cwd, timeout = probeTimeout(env) } = {}) => {
    const [cmd, ...pre] = archonCommand();
    const child = spawn(cmd, [...pre, ...args], { cwd, env: archonEnv(probeId), ...startEnv(archonEnv(probeId), { script: pre.length > 0 }), stdio: 'ignore', windowsHide: true, detached: true, timeout, killSignal: 'SIGKILL' });
    const alive = () => child.exitCode === null && child.signalCode === null;
    const stop = async () => {
      if (!alive()) return;
      if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(child.pid), '/t', '/f'], { windowsHide: true, timeout: probeTimeout(env) });
      else {
        try { process.kill(-child.pid, 'SIGKILL'); } catch { try { child.kill('SIGKILL'); } catch { /* already gone */ } }
      }
      await new Promise((resolve) => {
        const timer = setTimeout(resolve, 5_000);
        child.once('exit', () => { clearTimeout(timer); resolve(); });
      });
    };
    return { pid: child.pid, alive, stop };
  });

  // Jev: the shared launcher only, one recorded request per probe, the fixture copied beside the probe's own home.
  const jev = overrides.jev ?? {};
  const jevCall = jev.call ?? ((file) => callJev('decide', file, env));
  const jevRequest = jev.request ?? ((probeId, name) => {
    const source = fixturePath(name);
    const request = JSON.parse(fs.readFileSync(source, 'utf8'));
    request.model = JEV_MODEL;
    const size = requestSize(request);
    if (size > MAX_REQUEST_CHARS) throw new Error(`${name} needs ${size} characters, over the limit of ${MAX_REQUEST_CHARS}`);
    const file = path.join(work(probeId), name);
    fs.writeFileSync(file, JSON.stringify(request));
    return file;
  });

  // DeepSeek: the key, the balance endpoint, a scratch project and the workflow command that runs there.
  const deepseek = overrides.deepseek ?? {};
  const hbPath = options.hbPath ?? (compiled ? path.join(builderRoot, 'bin/hb.mjs') : process.argv[1]);
  const hb = (cwd, args) => {
    const res = spawnSync(process.execPath, [hbPath, ...args], { cwd, env: { ...env, HB_PROJECT: cwd }, ...startEnv({ ...env, HB_PROJECT: cwd }), encoding: 'utf8', timeout: 600_000, windowsHide: true, maxBuffer: 1 << 28 });
    if (res.error?.code === 'ETIMEDOUT') throw new Error(`hb ${args.join(' ')} ran past its limit of 600000 ms, so it was ended`);
    if (res.status !== 0) throw new Error(`hb ${args.join(' ')} failed: ${firstLines(res.stderr || res.stdout)}`);
    return res.stdout;
  };
  const scratch = async (probe) => {
    const dir = createScratchProject(probe.id, { home: userHome(env) });
    fs.writeFileSync(path.join(dir, 'README.md'), `# ${probe.id}\n\nA disposable project for hb probe.\n`);
    gitRepo(env, dir);
    hb(dir, ['init', '--local-remote']);
    const manifest = readJson(manifestPath(dir));
    manifest.modelSet = 'deepseek-only';
    manifest.jev = false;
    manifest.checks = { test: 'node --version' };
    delete manifest.testBudget;
    const pin = archonPin(project);
    if (pin) manifest.components = { ...(manifest.components ?? {}), archon: { ...(manifest.components?.archon ?? {}), source: { type: 'github-release', repo: 'coleam00/Archon', constraint: pin } } };
    writeJson(manifestPath(dir), manifest);
    hb(dir, ['apply', '--as', 'probe:coordinator']);
    hb(dir, ['tools']);
    return dir;
  };
  const aiSteps = deepseek.aiSteps ?? ((probe) => {
    if (probe.workflow === 'hornbook-groom') {
      try { return workflowSteps(project, 'hornbook-groom').length; } catch { return 1; }
    }
    const file = probe.workflow ? fixturePath('scratch', probe.workflow, `${probe.workflow}.yaml`) : null;
    if (!file || !exists(file)) return 1;
    return parseNodes(fs.readFileSync(file, 'utf8')).nodes.filter((n) => n.ai).length;
  });
  const balance = deepseek.balance ?? (() => readBalance(env));
  const runWorkflowHere = deepseek.run ?? (async (probe) => {
    const dir = await scratch(probe);
    if (probe.id === 'deepseek-groom') {
      hb(dir, ['task', 'init', '--prefix', 'PR', '--as', 'probe:coordinator']);
      hb(dir, ['task', 'new', 'Add one README sentence', '--as', 'probe:coordinator']);
      writeFixtureTask(dir);
      hb(dir, ['task', 'save', 'PR-1', '--as', 'probe:coordinator']);
      const record = await runWorkflow(dir, 'hornbook-groom', '', { task: 'PR-1', actor: 'probe:coordinator', noWorktree: true });
      return { status: record.status, verdict: record.verdict, bindings: record.bindings, costUsd: record.tokens?.run?.costUsd ?? null, cliEstimateUsd: record.cliEstimateUsd ?? record.tokens?.run?.cliEstimateUsd ?? null, artifacts: record.artifacts };
    }
    const target = path.join(dir, '.archon/workflows/hornbook', probe.workflow);
    fs.mkdirSync(target, { recursive: true });
    fs.copyFileSync(fixturePath('scratch', probe.workflow, `${probe.workflow}.yaml`), path.join(target, `${probe.workflow}.yaml`));
    const record = await runWorkflow(dir, probe.workflow, '', { noWorktree: true });
    return { status: record.status, verdict: record.verdict, bindings: record.bindings, costUsd: record.tokens?.run?.costUsd ?? null, cliEstimateUsd: record.cliEstimateUsd ?? record.tokens?.run?.cliEstimateUsd ?? null, artifacts: record.artifacts };
  });

  return {
    project,
    env,
    now,
    print,
    root,
    runDir,
    work,
    fixturePath,
    history: () => readHistory(project),
    archon: {
      version: archonVersion,
      run: archonRun,
      spawn: archonSpawn,
      env: archonEnv,
      command: archonCommand,
    },
    jev: { call: jevCall, request: jevRequest },
    deepseek: {
      key: deepseek.key ?? (() => env.DEEPSEEK_API_KEY ?? null),
      balance,
      aiSteps,
      scratch,
      run: runWorkflowHere,
      hb,
    },
  };
}

// The balance endpoint's answer: availability, the USD amount and every other currency holding a non-zero amount.
async function readBalance(env) {
  const key = env.DEEPSEEK_API_KEY;
  let res;
  try { res = await fetch('https://api.deepseek.com/user/balance', { headers: { Authorization: `Bearer ${key}` } }); }
  catch (e) { throw new Error(`cannot read the DeepSeek balance: ${e.message}`); }
  if (!res.ok) throw new Error(`cannot read the DeepSeek balance: HTTP ${res.status}`);
  let data;
  try { data = await res.json(); } catch { throw new Error('cannot read the DeepSeek balance: the answer is not JSON'); }
  if (typeof data?.is_available !== 'boolean') throw new Error('cannot read the DeepSeek balance: no is_available is reported');
  const infos = Array.isArray(data.balance_infos) ? data.balance_infos : [];
  const usd = infos.find((i) => i?.currency === 'USD');
  const other = infos.filter((i) => i?.currency !== 'USD' && Number(i?.total_balance) > 0).map((i) => i.currency);
  return { is_available: data.is_available, usd: usd ? Number(usd.total_balance) : null, other };
}

// A task at REFINING with one README sentence and the sections a groom fills: the scratch project's own task, saved
// under the probe's coordinator before the workflow starts.
function writeFixtureTask(dir) {
  const folder = path.join(dir, 'backlog/tasks');
  const file = fs.readdirSync(folder).find((f) => f.toLowerCase().startsWith('pr-1 - '));
  if (!file) throw new Error('the scratch project has no task PR-1');
  const target = path.join(folder, file);
  let text = fs.readFileSync(target, 'utf8').replace(/\r\n/g, '\n');
  text = text.replace(/^po:.*$/m, 'po: probe:coordinator').replace(/^coordinator:.*$/m, 'coordinator: probe:coordinator');
  const body = (marker, content) => `<!-- ${marker}:BEGIN -->\n${content}\n<!-- ${marker}:END -->`;
  text = text.replace(/\n## [\s\S]*$/, '\n') + [
    '## Description', '', body('SECTION:DESCRIPTION', 'The README says what the project is in one sentence.'),
    '', '## Scope', '', body('SECTION:HB_SCOPE', 'README.md.'),
    '', '## Excluded', '', body('SECTION:HB_EXCLUDED', 'Everything else.'),
    '', '## Acceptance Criteria', '', body('AC', '- [ ] #1 The README has one sentence saying what the project is.'),
    '', '## Definition of Done', '', body('DOD', '- [ ] #1 The sentence is committed.'),
    '', '## Implementation Plan', '', body('SECTION:PLAN', '1. Write the sentence.'),
  ].join('\n') + '\n';
  fs.writeFileSync(target, text);
}

// --- Archon probes -------------------------------------------------------------------------------

function prepareArchon(ctx, id, name) {
  const dir = ctx.work(id, 'repo');
  copyTree(ctx.fixturePath('archon', name), dir);
  gitRepo(ctx.env, dir);
  return dir;
}

async function archonIgnoredKeys(ctx) {
  const dir = prepareArchon(ctx, 'archon-ignored-keys', 'ignored-keys');
  const res = ctx.archon.run('archon-ignored-keys', workflowArgs(ctx.archon.version(), ['workflow', 'run', 'probe-ignored-keys', '--dry-run', '--json', '--exec-code']), { cwd: dir });
  const text = res.output;
  // A probe workflow Archon cannot load says nothing about the finding: it is the probe's error, not a change.
  if (/failed to load/i.test(text)) {
    let reason;
    try { reason = JSON.parse(res.stdout).error; } catch { /* not JSON: take the line from the output */ }
    throw new Error(firstLines(String(reason ?? text).split(/\r?\n/).find((l) => /failed to load/i.test(l))).replace(/^Error:\s*/, ''));
  }
  const warned = /ignor/i.test(text) && ['env', 'baseUrl', 'apiKey'].every((key) => text.includes(key));
  const base = ctx.env.ANTHROPIC_BASE_URL;
  const printed = base ? text.includes(`ANTHROPIC_BASE_URL=${base}`) : !/ANTHROPIC_BASE_URL=/.test(text);
  return {
    version: ctx.archon.version(),
    requests: 0,
    checks: [check('F-ARCHON-1', res.status === 0 && warned && printed, `exit ${res.status}; ${warned ? 'warned env, baseUrl and apiKey ignored' : 'did not warn all three keys ignored'}; ${printed ? (base ? 'printed the process ANTHROPIC_BASE_URL' : 'printed no ANTHROPIC_BASE_URL') : 'did not print the process ANTHROPIC_BASE_URL'}`)],
  };
}

async function archonContextResume(ctx) {
  const dir = prepareArchon(ctx, 'archon-context-resume', 'context-resume');
  const res = ctx.archon.run('archon-context-resume', ['validate', 'workflows'], { cwd: dir });
  const expected = "'context.resume' is only supported on command and prompt nodes";
  return {
    version: ctx.archon.version(),
    requests: 0,
    checks: [check('F-ARCHON-2', res.status === 1 && res.output.includes(expected), `exit ${res.status}: ${firstLines(res.output)}`)],
  };
}

async function archonDefaultAssistant(ctx) {
  const dir = ctx.work('archon-default-assistant', 'repo');
  fixtureGit(ctx.env, dir, 'init', '-q', '-b', 'main');
  const res = ctx.archon.run('archon-default-assistant', ['validate', 'workflows'], { cwd: dir });
  return {
    version: ctx.archon.version(),
    requests: 0,
    checks: [check('F-ARCHON-4', res.status === 1 && res.output.includes("No default provider: set 'defaultAssistant'"), `exit ${res.status}: ${firstLines(res.output)}`)],
  };
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function listedRuns(ctx, id, dir) {
  const res = ctx.archon.run(id, ['workflow', 'runs', '--json'], { cwd: dir });
  let data;
  try { data = JSON.parse(res.stdout); } catch { return []; }
  const runs = Array.isArray(data) ? data : data?.runs;
  return Array.isArray(runs) ? runs : [];
}

// An Archon answer in words: a JSON answer spans lines, so its first line is only a brace.
function answerWords(res) {
  let data;
  try { data = JSON.parse(res.stdout); } catch { return firstLines(res.output); }
  if (data?.refusal?.code) return `refused with ${data.refusal.code}`;
  if (typeof data?.error === 'string') return firstLines(data.error);
  return data?.runs?.[0]?.stop ?? JSON.stringify(data);
}

async function archonCancel(ctx) {
  const dir = prepareArchon(ctx, 'archon-cancel', 'cancel');
  const version = ctx.archon.version();
  const project = operatorCli(version) && registeredProject(args => {
    const result = ctx.archon.run('archon-cancel', args, { cwd: dir });
    if (result.status !== 0) throw new Error(refusal(result) ?? firstLines(result.output));
    return JSON.parse(result.stdout);
  }, dir);
  const start = ['workflow', 'run', 'probe-cancel', '--no-worktree'];
  if (project) start.push('');
  const listed = () => listedRuns(ctx, 'archon-cancel', dir).find((r) => r && typeof r.id === 'string' && (r.workflow_name === 'probe-cancel' || r.workflow === 'probe-cancel'));
  const limit = probeTimeout(ctx.env);
  const deadline = Date.now() + limit;
  const handle = ctx.archon.spawn('archon-cancel', workflowArgs(version, start, project), { cwd: dir });
  try {
    // 0.20 lists a run as pending first and refuses to stop it then, so only a running run answers the question.
    let run;
    while (run?.status !== 'running' && handle.alive() && Date.now() < deadline) {
      run = listed() ?? run;
      if (run?.status !== 'running') await sleep(250);
    }
    if (run?.status !== 'running') throw new Error(`the foreground run was not listed as running by workflow runs (${run ? `last listed as ${run.status}` : 'never listed'}; limit ${limit} ms)`);
    const res = ctx.archon.run('archon-cancel', workflowArgs(version, ['workflow', 'cancel', run.id]), { cwd: dir });
    const alive = handle.alive();
    const status = listed()?.status;
    const holds = operatorCli(version)
      ? res.status === 0 && status === 'cancelled'
      : res.status !== 0 && /cannot be stopped from here/i.test(res.output) && alive;
    return {
      version,
      requests: 0,
      checks: [check('F-ARCHON-3', holds, `cancel exited ${res.status}: ${answerWords(res)}; the run is ${status ? `listed as ${status}` : 'not listed'}${alive ? '' : ' and its process has ended'}`)],
    };
  } finally {
    await handle.stop();
  }
}

// --- Jev probes ----------------------------------------------------------------------------------

function jevFailure(answer, requests, version) {
  const error = answer.started ? new Error(`Jev failed: ${answer.cause}`) : new ProbeRefusal(answer.cause);
  error.requests = requests;
  error.version = version;
  return error;
}

function jevAnswer(ctx, probe) {
  ctx.print('1 request; price not reported');
  const file = ctx.jev.request(probe.id, probe.fixture);
  const answer = ctx.jev.call(file);
  if (!answer.ok) throw jevFailure(answer, answer.started ? 1 : 0, answer.model ?? null);
  return answer;
}

const reportModel = (answer) => (typeof answer.model === 'string' && answer.model.trim() !== '' ? `reported model ${answer.model}` : 'reported no model');

async function jevAdjudication(ctx) {
  const answer = jevAnswer(ctx, PROBES.find((p) => p.id === 'jev-adjudication'));
  const d = answer.decisions ?? {};
  const good = (ids, status, value) => ids.every((id) => d[id]?.status === status && d[id]?.value === value && d[id]?.probability >= 0.8);
  // DH-2311: c<i> asks whether the finding's own receipt settles it, which Jev mode cites by fallback anyway, so only a
  // missing answer or a confident false matters; the probability moves between runs of the same model.
  const cited = (ids) => ids.every((id) => typeof d[id]?.value === 'boolean' && !(d[id].status === 'selected' && d[id].value === false));
  const show = (id) => `${id} ${d[id]?.status ?? 'missing'} ${JSON.stringify(d[id]?.value)} p=${d[id]?.probability ?? 'missing'}`;
  return {
    version: answer.model ?? null,
    requests: 1,
    checks: [
      check('F-JEV-1', good(['d0', 'd1'], 'selected', 'accepted'), `${show('d0')}; ${show('d1')}`),
      check('F-JEV-2', cited(['c0', 'c1']), `${show('c0')}; ${show('c1')}`),
      check('F-JEV-4', typeof answer.model === 'string' && answer.model.trim() !== '', reportModel(answer)),
    ],
  };
}

async function jevAcceptance(ctx) {
  const answer = jevAnswer(ctx, PROBES.find((p) => p.id === 'jev-acceptance'));
  const d = answer.decisions ?? {};
  const ids = Object.keys(d).filter((id) => /^m\d+$/.test(id));
  const selected = ids.filter((id) => d[id]?.status === 'selected').length;
  const notMet = ids.filter((id) => d[id]?.value === false).length;
  return {
    version: answer.model ?? null,
    requests: 1,
    checks: [
      check('F-JEV-3', ids.length === 16 && selected <= 2 && notMet <= 2, `${ids.length} m questions; ${selected} selected; ${notMet} answer false`),
      check('F-JEV-4', typeof answer.model === 'string' && answer.model.trim() !== '', reportModel(answer)),
    ],
  };
}

// --- DeepSeek probes -----------------------------------------------------------------------------

// Every paid probe refuses before any workflow run: the key, an available balance, USD as the only non-zero currency,
// and (DeepSeek) a high estimate that keeps this local month's recorded spend within the cap. A refusal after the
// balance was read keeps that reading in the record.
async function deepseekNeeds(probe, ctx) {
  const steps = ctx.deepseek.aiSteps(probe);
  ctx.print(`1 workflow run; ${steps} AI steps; high estimate US$${probe.estimateUsd.toFixed(2)}`);
  if (!ctx.deepseek.key()) throw new ProbeRefusal('DEEPSEEK_API_KEY is not set');
  const before = await ctx.deepseek.balance();
  const refused = (cause) => Object.assign(new ProbeRefusal(cause), { balanceBefore: before.usd, requests: 0 });
  if (before.is_available !== true) throw refused('the DeepSeek balance reports is_available false');
  if (before.other.length) throw refused(`the DeepSeek balance holds other non-zero currencies: ${before.other.join(', ')}`);
  if (before.usd === null) throw refused('the DeepSeek balance has no USD entry');
  const spent = monthSpend(readHistory(ctx.project), ctx.now());
  if (round(spent + probe.estimateUsd) > DEEPSEEK_CAP_USD) {
    throw refused(`this probe's high estimate US$${probe.estimateUsd.toFixed(2)} would take this month's recorded DeepSeek spend from US$${spent} past US$${DEEPSEEK_CAP_USD}`);
  }
  return before;
}

async function deepseekProbe(probe, ctx) {
  const before = await deepseekNeeds(probe, ctx);
  // A run that fails may still have spent: keep the known request and starting balance, and read what is left so the
  // history line carries the spend and the monthly cap sees it.
  const failed = async (cause) => {
    const e = cause instanceof Error ? cause : new Error(String(cause));
    e.requests = 1;
    e.balanceBefore = before.usd;
    try {
      const after = await ctx.deepseek.balance();
      e.balanceAfter = after.usd;
      e.balanceDifference = round(before.usd - after.usd);
    } catch { /* the balance cannot be read: the record keeps what it already knew */ }
    throw e;
  };
  let outcome;
  try { outcome = await ctx.deepseek.run(probe, before); }
  catch (e) { await failed(e); }
  let after;
  try { after = await ctx.deepseek.balance(); }
  catch (e) { await failed(e); }
  // The balance falls as the run spends, so the difference is the spend itself: before minus after.
  return { outcome, before, after, difference: round(before.usd - after.usd) };
}

function bindingLine(bindings) {
  const list = Object.values(bindings ?? {});
  if (!list.length) return 'no AI binding was recorded';
  return list.map((b) => `${b.provider}/${b.resolvedModel ?? b.requestedModel}`).join(', ');
}

function allDeepseek(bindings) {
  const list = Object.values(bindings ?? {});
  return list.length > 0 && list.every((b) => b?.provider === 'claude' && [b.requestedModel, b.resolvedModel].filter(Boolean).every((m) => m === DEEPSEEK_MODEL));
}

const completed = (outcome) => outcome.status === 'completed' || outcome.verdict === 'passed';

function deepseekChecks(probe, outcome) {
  const checks = [];
  if (probe.id === 'deepseek-groom') {
    checks.push(check('F-DS-1', completed(outcome) && allDeepseek(outcome.bindings), `${completed(outcome) ? 'the run completed' : `the run ended ${outcome.status ?? outcome.verdict ?? 'unknown'}`}; bindings ${bindingLine(outcome.bindings)}`));
  } else {
    // A record without an artifacts folder has no review.json to read: never fall back to the process's working
    // directory, where an unrelated review.json could pass the check.
    let findings = null;
    if (typeof outcome.artifacts === 'string' && outcome.artifacts !== '') {
      findings = [];
      try {
        const data = JSON.parse(fs.readFileSync(path.join(outcome.artifacts, 'review.json'), 'utf8'));
        findings = Array.isArray(data) ? data : data?.findings ?? [];
      } catch { /* the run wrote no readable review.json */ }
    }
    if (findings === null) checks.push(check('F-DS-2', false, 'the run recorded no artifacts directory'));
    else {
      const named = findings.some((f) => typeof f?.file === 'string' && f.file.replaceAll('\\', '/').replace(/^\.\//, '') === 'src/wrong.mjs');
      checks.push(check('F-DS-2', named, named ? 'a finding names src/wrong.mjs' : `review.json findings name ${findings.map((f) => f?.file).filter(Boolean).join(', ') || 'nothing'}`));
    }
  }
  // The table price is positive and, when the record keeps the Claude CLI figure, below it.
  const observed = `costUsd ${outcome.costUsd === null || outcome.costUsd === undefined ? 'is null' : `is ${JSON.stringify(outcome.costUsd)}`}`
    + (outcome.cliEstimateUsd === null || outcome.cliEstimateUsd === undefined ? '' : `; Claude CLI estimate is ${JSON.stringify(outcome.cliEstimateUsd)}`);
  const priced = typeof outcome.costUsd === 'number' && outcome.costUsd > 0;
  const below = outcome.cliEstimateUsd === null || outcome.cliEstimateUsd === undefined
    || Number(outcome.cliEstimateUsd) > Number(outcome.costUsd);
  checks.push(check('F-DS-3', priced && below, observed));
  return checks;
}

async function deepseekRunProbe(probe, ctx) {
  const { outcome, before, after, difference } = await deepseekProbe(probe, ctx);
  return {
    version: DEEPSEEK_MODEL,
    requests: 1,
    balanceBefore: before.usd,
    balanceAfter: after.usd,
    balanceDifference: difference,
    checks: deepseekChecks(probe, outcome),
  };
}

async function deepseekGroom(ctx) {
  return deepseekRunProbe(PROBES.find((p) => p.id === 'deepseek-groom'), ctx);
}

async function deepseekReview(ctx) {
  return deepseekRunProbe(PROBES.find((p) => p.id === 'deepseek-review'), ctx);
}

// --- triggers ------------------------------------------------------------------------------------

// After an hb upgrade that activated a release, the four free Archon probes run once when the lock names a version
// other than the last successful Archon observation. An upgrade that finds nothing to do retries them while the lock
// version is still unprobed. The upgrade's own result decides whether it got that far: --no-activate, a failed
// validation, and a build or install that threw never reach the probes. Nothing here throws or changes the exit code.
export async function probeAfterUpgrade(project, { noProbe = false, noActivate = false, result, env = process.env, now = () => new Date(), print = console.log, context } = {}) {
  if (noProbe || noActivate) return [];
  if (result && !result.activated && !result.upToDate) return [];
  let locked;
  try { locked = readJson(lockPath(project), {}).components?.archon?.version ?? null; } catch { return []; }
  if (!locked) return [];
  const last = lastSuccessful(readHistory(project), 'archon');
  if (last?.version === locked) return [];
  const ctx = context ?? createContext(project, { env, now, print });
  try {
    print(`Checking that Archon ${locked} behaves as hb expects; this can take a minute, and the new version is already active.`);
    return await runProbes(PROBES.filter((p) => p.service === 'archon'), ctx);
  } catch (e) {
    print(`probe: the Archon probes did not run after the upgrade: ${String(e?.message ?? e).split('\n')[0]}`);
    return [];
  }
}
