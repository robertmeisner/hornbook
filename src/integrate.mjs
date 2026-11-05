// harness-integrate on the host: launch pins the task facts and target in a git-ignored journal, the model-free run
// prepares a merge candidate, and finish checks that candidate again, re-runs the release checks, re-reads every pin
// and the permission, updates the target by compare-and-swap and records one verify receipt.
// The journal is an index only: every value that carries authority is read again from git, origin or the ledger.
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { actorOf, archonJson, fetchBranch, gone, taskScript, verifyRun } from './archon.mjs';
import { readActive, releasePath } from './project.mjs';
import { exists, git, readJson, sha256 } from './util.mjs';

export const INTEGRATE = 'harness-integrate';

// Refusal codes. retry: hb run --check may finish later; hold: needs a person (or --reconcile); final: launch again.
// Codes in KEEP are refused without writing the journal: another process may own it, or nothing changed.
const REFUSALS = {
  'no-task': 'final', 'not-authorized': 'final', 'wrong-stage': 'final', 'no-claim-baseline': 'final', 'reviewed-head-mismatch': 'final',
  'no-integration': 'final', 'no-origin-target': 'final', 'no-worktree': 'final', 'run-unfinished': 'final', 'base-failed': 'final',
  'no-run': 'final', 'ambiguous-launch': 'hold', 'no-journal': 'final', 'wrong-actor': 'retry', 'run-failed': 'final', 'run-mismatch': 'final',
  'fast-forward': 'final', 'already-integrated': 'final', 'candidate-parents': 'final', 'candidate-tree': 'final', 'candidate-dirty': 'final',
  'candidate-changed': 'final', 'checks-altered': 'final', 'check-failed': 'retry', 'release-changed': 'final', 'task-changed': 'final',
  'target-moved': 'final', 'range-differs': 'retry', permission: 'retry', 'lock-held': 'retry', 'push-failed': 'retry',
  'ambiguous-update': 'hold', 'not-contained': 'hold', 'reconciled-already': 'final', 'no-reconcile-window': 'retry',
};
const KEEP = new Set(['no-journal', 'wrong-actor', 'lock-held', 'reconciled-already', 'no-reconcile-window']);
const PHASES = ['launching', 'running', 'prepared', 'checked', 'intent', 'pushed', 'updated', 'recorded', 'done'];
const PUSHED = PHASES.slice(PHASES.indexOf('pushed'));
const UNFINISHED_RUN = ['running', 'pending', 'queued', 'paused'];
const ACTOR = /^[a-z]+:\S+$/;

export class Refusal extends Error {
  constructor(code, message, file = null) {
    super(`integrate refused [${code}]: ${message}${file ? `; journal ${file}` : ''}`);
    this.code = code;
  }
}

// --- journal ---

const dir = (project) => path.join(project, '.harness/integration');
const fileOf = (project, name) => path.join(dir(project), `${name}.json`);
const now = () => new Date().toISOString();

function save(file, j) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(j, null, 2)}\n`);
  fs.renameSync(tmp, file);
}

// Journals are <launch>.json until Archon names the run, then <run>.json; batch files and temporaries are skipped.
export function journals(project) {
  const d = dir(project);
  return (exists(d) ? fs.readdirSync(d) : []).filter((f) => /^[\w-]+\.json$/.test(f)).map((f) => {
    try { return { file: path.join(d, f), j: readJson(path.join(d, f)) }; } catch { return null; }
  }).filter((x) => x?.j?.v === 1);
}

const finished = (j) => j.phase === 'done' || (j.phase === 'refused' && REFUSALS[j.refusal?.code] === 'final');
// A journal blocks a new launch while its run may still be going or once it has an intent to update the target.
// A run refused before its intent has changed nothing outside this machine; a new launch replaces it.
const blocking = (j) => {
  if (finished(j)) return false;
  const at = j.phase === 'refused' ? j.refusal.from : j.phase;
  return at === 'launching' || at === 'running' || PHASES.indexOf(at) >= PHASES.indexOf('intent');
};

// Records a refusal in the journal with the phase it was refused at, unless the code leaves the journal as it is.
function mark(code, message, { file, j }) {
  if (!KEEP.has(code)) save(file, { ...j, phase: 'refused', refusal: { code, message, kind: REFUSALS[code], from: j.phase === 'refused' ? j.refusal.from : j.phase, at: now() } });
}
function refuse(code, message, at) {
  mark(code, message, at);
  throw new Refusal(code, message, at.file);
}

// --- locks ---

// Exclusive by file creation. A lock whose owner process on this machine has gone is taken over, under a second
// lock so two recoverers never both remove it; a live owner's lock is never removed.
export function withLock(file, fn) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const take = () => { try { fs.writeFileSync(file, JSON.stringify({ pid: process.pid, host: os.hostname(), at: now() }), { flag: 'wx' }); return true; } catch (e) { if (e.code === 'EEXIST') return false; throw e; } };
  if (!take()) {
    const recover = `${file}.recover`;
    let owner = null;
    try { fs.writeFileSync(recover, String(process.pid), { flag: 'wx' }); } catch { throw new Refusal('lock-held', `${file} is being recovered by another process`); }
    try {
      try { owner = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* being written or gone */ }
      if (owner?.host === os.hostname() && gone(owner.pid)) fs.rmSync(file, { force: true });
    } finally { fs.rmSync(recover, { force: true }); }
    if (!take()) throw new Refusal('lock-held', `${file} is held by process ${owner?.pid ?? 'unknown'} on ${owner?.host ?? 'unknown'} since ${owner?.at ?? 'unknown'}`);
  }
  try { return fn(); } finally { fs.rmSync(file, { force: true }); }
}

const lockDir = (project) => path.join(dir(project), 'locks');
const targetLock = (project, integration) => path.join(lockDir(project), `${sha256(`${git(project, 'remote', 'get-url', 'origin').stdout.trim()}\0${integration}`)}.lock`);

// --- facts ---

const rev = (project, ref) => git(project, 'rev-parse', '-q', '--verify', `${ref}^{commit}`).stdout.trim() || null;
const isAncestor = (project, a, b) => git(project, 'merge-base', '--is-ancestor', a, b).status === 0;

// Whether harness.json at `commit` lets `actor` update `branch`: one exact entry, no patterns.
export function permission(project, commit, branch, actor) {
  const no = (reason) => ({ ok: false, reason });
  const shown = git(project, 'show', `${commit}:harness.json`);
  if (!shown.ok) return no(`harness.json is missing at ${commit.slice(0, 12)}`);
  let allow;
  try { allow = JSON.parse(shown.stdout).integration?.allow; } catch { return no(`harness.json at ${commit.slice(0, 12)} is not valid JSON`); }
  if (allow === undefined) return no(`harness.json at ${commit.slice(0, 12)} has no integration.allow`);
  const words = (e) => [e?.branch, ...(Array.isArray(e?.actors) ? e.actors : [])];
  if (!Array.isArray(allow) || allow.some((e) => typeof e?.branch !== 'string' || !Array.isArray(e.actors) || words(e).some((w) => typeof w !== 'string' || !w))) {
    return no('integration.allow is malformed: expected [{"branch": "<name>", "actors": ["<host>:<name>"]}]');
  }
  if (allow.some((e) => words(e).some((w) => /[*?[\]]/.test(w)))) return no('integration.allow uses a pattern; only exact branch and actor names count');
  const entries = allow.filter((e) => e.branch === branch);
  if (!entries.length) return no(`integration.allow has no entry for ${branch}`);
  if (entries.length > 1) return no(`integration.allow has ${entries.length} entries for ${branch}`);
  if (!entries[0].actors.includes(actor)) return no(`integration.allow does not name ${actor} for ${branch}`);
  return { ok: true, reason: `integration.allow names ${actor} for ${branch}` };
}

// The task facts a launch pins and a finish requires unchanged.
function facts(show) {
  const d = show.derived;
  return { taskVersion: show.version, batchBaseline: d.batchBaseline, claimBaseline: (d.claim ?? d.released)?.baseline ?? null, reviewedHead: d.reviewedHead };
}

const checksOf = (project, release) => readJson(path.join(releasePath(project, release), 'archon/harness/.shared/checks.json'), {});

// --- launch ---

// Every launch check, then the journal, written before Archon starts; the per-task lock makes check and reservation one step.
export function launchIntegrate(project, { task, actor, noWorktree, listRuns }) {
  if (!task) throw new Refusal('no-task', `${INTEGRATE} needs --task`);
  if (!ACTOR.test(actor ?? '')) throw new Refusal('not-authorized', 'name the task coordinator or PO with --as <host>:<name>');
  if (noWorktree) throw new Refusal('no-worktree', `${INTEGRATE} runs only in an isolated worktree; drop --no-worktree`);
  return withLock(path.join(lockDir(project), `task-${sha256(task).slice(0, 16)}.lock`), () => {
    const show = taskScript(project, ['show', task, '--json']);
    const { meta, derived: d } = show;
    const roles = [meta.coordinator, meta.po].filter((r) => r && r !== 'pool:agents');
    if (actor === 'pool:agents' || !roles.includes(actor)) throw new Refusal('not-authorized', `${actor} is not the coordinator (${meta.coordinator || 'none'}) or PO (${meta.po || 'none'}) of ${task}`);
    if (d.stage !== 'VERIFY') throw new Refusal('wrong-stage', `${task} is at ${d.stage}, not VERIFY`);
    const pinned = facts(show);
    if (!pinned.claimBaseline) throw new Refusal('no-claim-baseline', `${task} has no claim baseline`);
    if (!d.reviewedHead || d.reviewedHead !== d.inputs?.taskBranch) throw new Refusal('reviewed-head-mismatch', `the reviewed head ${d.reviewedHead ?? 'none'} is not the task branch head ${d.inputs?.taskBranch ?? 'none'}`);
    if (!meta.integration) throw new Refusal('no-integration', `${task} has no integration branch`);
    const fetched = fetchBranch(project, meta.integration);
    if (!fetched.ref) throw new Refusal('no-origin-target', `origin has no readable ${meta.integration}${fetched.error ? `: ${fetched.error}` : ''}`);
    const open = journals(project).find((x) => x.j.task === task && blocking(x.j));
    if (open) throw new Refusal('run-unfinished', `${task} has an unfinished integration ${open.j.run ?? open.j.launch} at ${open.j.phase}${open.j.refusal ? ` (${open.j.refusal.code})` : ''}`, open.file);
    const active = (listRuns().runs ?? []).filter((r) => r.workflow_name === INTEGRATE && UNFINISHED_RUN.includes(r.status) && String(r.user_message ?? '').trim().split(' ')[0] === task);
    if (active.length) throw new Refusal('run-unfinished', `Archon has an unfinished ${INTEGRATE} run for ${task}: ${active.map((r) => r.id).join(', ')}`);
    const target = rev(project, fetched.ref);
    const release = readActive(project).release;
    const launch = `${Date.now().toString(36)}-${randomBytes(4).toString('hex')}`;
    const j = {
      v: 1, launch, run: null, message: `${task} target=${target} reviewed=${d.reviewedHead} launch=${launch}`, actor, task, ...pinned,
      ledger: show.ledger, integration: meta.integration, target, release, workflow: INTEGRATE, checks: checksOf(project, release),
      base: `hb/integrate-base/${launch}`, permissionAtLaunch: permission(project, target, meta.integration, actor),
      phase: 'launching', refusal: null, candidate: null, hostChecks: [], intent: null, pushProof: null, reconciled: false, receipt: null, at: now(),
    };
    const file = fileOf(project, launch);
    save(file, j);
    const branched = git(project, 'branch', j.base, target);
    if (!branched.ok) {
      fs.rmSync(file, { force: true });
      throw new Refusal('base-failed', `cannot create ${j.base}: ${branched.stderr.trim()}`);
    }
    return { ...j, file };
  });
}

// After the Archon process ends: bind the journal to the run Archon named, or drop it when no run started, or keep it
// for a person when the run cannot be told. The per-launch base branch is deleted once the run's worktree is cut.
export function settleLaunch(project, launch, runId, count) {
  const file = fileOf(project, launch.launch);
  const j = readJson(file);
  if (runId) {
    save(file, { ...j, run: runId, phase: 'running' });
    fs.renameSync(file, fileOf(project, runId));
    git(project, 'branch', '-D', j.base);
    return fileOf(project, runId);
  }
  if (!count) {
    fs.rmSync(file, { force: true });
    git(project, 'branch', '-D', j.base);
    throw new Refusal('no-run', `Archon started no ${INTEGRATE} run with this launch's message; nothing to finish`);
  }
  refuse('ambiguous-launch', `${count} new ${INTEGRATE} runs carry this launch's message; abandon the extra runs in Archon, then remove the journal`, { file, j });
}

// A run named only after a signal is bound and closed; a run never named is kept for a person.
export function cancelLaunch(project, launch, runId) {
  if (!runId) {
    const file = fileOf(project, launch.launch);
    mark('ambiguous-launch', 'stopped before Archon named the run; check Archon for a run with this message, abandon it, then remove the journal', { file, j: readJson(file) });
    return;
  }
  const file = settleLaunch(project, launch, runId);
  mark('run-failed', `run ${runId} was cancelled`, { file, j: readJson(file) });
}

// The journal of a run, or the launch journal whose message Archon recorded for it, bound now.
function loadJournal(project, runId, message) {
  const file = fileOf(project, runId);
  if (exists(file)) return { file, j: readJson(file) };
  const launch = journals(project).find((x) => !x.j.run && x.j.message === message && x.j.phase !== 'refused');
  if (!launch) throw new Refusal('no-journal', `no integration journal names run ${runId}; only a run started by hb run ${INTEGRATE} can finish`);
  return { file: settleLaunch(project, launch.j, runId), j: readJson(fileOf(project, runId)) };
}

// --- finish ---

// The candidate the run left, accepted only as the exact merge of the pinned target and reviewed head.
function acceptCandidate(project, at, wt) {
  const { j } = at;
  const fail = (code, message) => refuse(code, message, at);
  if (!wt || !exists(wt)) fail('candidate-dirty', `the run's worktree ${wt} is gone`);
  const head = rev(wt, 'HEAD');
  if (j.candidate && (head !== j.candidate || rev(project, `refs/hb/integrate/${j.run}`) !== j.candidate)) fail('candidate-changed', `the candidate was ${j.candidate}; the worktree holds ${head} and refs/hb/integrate/${j.run} ${rev(project, `refs/hb/integrate/${j.run}`)}`);
  if (git(wt, 'status', '--porcelain').stdout.trim()) fail('candidate-dirty', `the run's worktree ${wt} is not clean`);
  if (head === j.target || isAncestor(project, j.reviewedHead, j.target)) fail('already-integrated', `${j.integration} at ${j.target.slice(0, 12)} already contains ${j.reviewedHead.slice(0, 12)}`);
  if (head === j.reviewedHead) fail('fast-forward', `the candidate is the reviewed head itself, not a merge`);
  const parents = git(project, 'rev-list', '--parents', '-n', '1', head).stdout.trim().split(' ').slice(1);
  if (parents.join(' ') !== `${j.target} ${j.reviewedHead}`) fail('candidate-parents', `the candidate ${head.slice(0, 12)} has parents ${parents.map((p) => p.slice(0, 12)).join(' ') || 'none'}, not the pinned target and the reviewed head`);
  const merged = git(project, 'merge-tree', '--write-tree', j.target, j.reviewedHead);
  const tree = git(project, 'rev-parse', `${head}^{tree}`).stdout.trim();
  if (!merged.ok || merged.stdout.split('\n')[0].trim() !== tree) fail('candidate-tree', `the candidate tree ${tree} is not git merge-tree's result for the pinned target and the reviewed head`);
  git(project, 'update-ref', `refs/hb/integrate/${j.run}`, head);
  return head;
}

// The release's checks, run by the host in a fresh detached worktree at the candidate.
function hostChecks(project, at, candidate) {
  const { j } = at;
  if (JSON.stringify(checksOf(project, j.release)) !== JSON.stringify(j.checks)) refuse('checks-altered', `the checks of release ${j.release} differ from the ones pinned at launch`, at);
  const wt = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'hb-integrate-')), 'wt');
  const added = git(project, 'worktree', 'add', '-q', '--detach', wt, candidate);
  if (!added.ok) refuse('check-failed', `cannot check out the candidate: ${added.stderr.trim()}`, at);
  try {
    return Object.entries(j.checks).map(([name, command]) => {
      const t = performance.now();
      const res = spawnSync(command, { shell: true, cwd: wt, encoding: 'utf8', maxBuffer: 1 << 28 });
      return { name, command, exitCode: res.status ?? 1, durationMs: Math.round(performance.now() - t), outputSha256: sha256(`${res.stdout ?? ''}${res.stderr ?? ''}`) };
    });
  } finally {
    git(project, 'worktree', 'remove', '--force', wt);
    fs.rmSync(path.dirname(wt), { recursive: true, force: true });
  }
}

// A push proves this run updated the ref only when git reports the exact pin..candidate update; "up to date" does not.
function push(project, j, candidate) {
  const dst = `refs/heads/${j.integration}`;
  const res = git(project, 'push', '--porcelain', 'origin', `--force-with-lease=${dst}:${j.target}`, `${candidate}:${dst}`);
  const line = res.stdout.split('\n').map((l) => l.split('\t')).find((f) => f[1]?.endsWith(`:${dst}`));
  const m = line?.[2]?.match(/^([0-9a-f]+)\.\.\.?([0-9a-f]+)/);
  if (res.ok && [' ', '+'].includes(line?.[0]) && m && j.target.startsWith(m[1]) && candidate.startsWith(m[2])) return { proof: { at: now(), from: j.target, to: candidate, out: line.join('\t') } };
  if (line?.[0] === '=') return { ambiguous: line.join('\t') };
  return { error: (res.stderr || res.stdout).trim() || `git exited ${res.status}` };
}

const crash = (point) => { if (process.env.HB_TEST_INTEGRATE_CRASH === point) process.kill(process.pid, 'SIGKILL'); };

// Finishes a run: every path re-checks the actor, the candidate, the checks and the pins before it pushes or records.
export function finishIntegrate(project, runId, actor, { reconcile = false } = {}) {
  const detail = archonJson(project, ['workflow', 'get', runId]);
  const first = loadJournal(project, runId, String(detail.user_message ?? '').trim());
  if (actor !== first.j.actor) throw new Refusal('wrong-actor', `${actor ?? 'nobody'} did not launch this integration; ${first.j.actor} finishes it`, first.file);
  return withLock(targetLock(project, first.j.integration), () => {
    const at = { file: first.file, j: readJson(first.file) };
    const { j } = at;
    const fail = (code, message) => refuse(code, message, at);
    if (j.phase === 'refused' && j.refusal.kind === 'final') throw new Refusal(j.refusal.code, j.refusal.message, at.file);
    const from = j.phase === 'refused' ? j.refusal.from : j.phase;
    if (reconcile && j.reconciled) throw new Refusal('reconciled-already', 'this integration was already reconciled once', at.file);
    if (String(detail.user_message ?? '').trim() !== j.message) fail('run-mismatch', `Archon's message for run ${runId} is not the one this launch pinned`);
    if (readActive(project).release !== j.release) fail('release-changed', `the active release is ${readActive(project).release}, not ${j.release}`);
    const record = verifyRun(project, runId, INTEGRATE);
    if (record.verdict !== 'passed') fail('run-failed', `run ${runId} is ${record.status}, verdict ${record.verdict}${record.problems.length ? `: ${record.problems.join('; ')}` : ''}`);
    const candidate = acceptCandidate(project, at, record.workingPath);
    // The phase never moves back, so a re-check keeps the evidence of an intent or a push.
    const progress = (phase, extra = {}) => { Object.assign(j, extra, { phase: PHASES.indexOf(phase) < PHASES.indexOf(from) ? from : phase, refusal: null, at: now() }); save(at.file, j); };
    const tipNow = () => (fetchBranch(project, j.integration).ref ? rev(project, `refs/remotes/origin/${j.integration}`) : null);
    progress('prepared', { candidate });
    const checks = hostChecks(project, at, candidate);
    progress('checked', { hostChecks: checks });
    const failed = checks.filter((c) => c.exitCode !== 0);
    if (failed.length) fail('check-failed', `check ${failed.map((c) => `${c.name} exited ${c.exitCode}`).join(', ')}`);
    // The pins, inside the lock, immediately before the update.
    if (readActive(project).release !== j.release) fail('release-changed', `the active release changed to ${readActive(project).release} during the checks`);
    const tip = tipNow();
    let window = false;
    if (PUSHED.includes(from)) {
      if (!tip || !(tip === candidate || isAncestor(project, candidate, tip))) fail('not-contained', `origin's ${j.integration} at ${tip ?? 'none'} does not contain the pushed candidate ${candidate}`);
    } else if (tip !== j.target) {
      if (from !== 'intent' || tip !== candidate) fail('target-moved', `origin's ${j.integration} is at ${tip ?? 'none'}, not the pinned ${j.target}`);
      if (!reconcile) fail('ambiguous-update', `origin's ${j.integration} already equals the candidate but this run has no proof it pushed it; check, then run hb run --check ${runId} --as ${j.actor} --reconcile`);
      window = true;
    }
    if (reconcile && !window) throw new Refusal('no-reconcile-window', '--reconcile applies only when the target equals the candidate after a recorded intent without push proof', at.file);
    const show = taskScript(project, ['show', j.task, '--json']);
    const changed = Object.entries(facts(show)).filter(([k, v]) => v !== j[k]).map(([k, v]) => `${k} ${v} (pinned ${j[k]})`);
    if (changed.length) fail('task-changed', `${j.task} changed since launch: ${changed.join(', ')}`);
    if (!PUSHED.includes(from) && !window && show.derived.stage !== 'VERIFY') fail('task-changed', `${j.task} is at ${show.derived.stage}, not VERIFY`);
    const range = taskScript(project, ['integration-check', j.task, '--base', j.target, '--head', candidate, '--json']);
    if (!range.ok) fail('range-differs', range.problems.join('; '));
    const allowed = permission(project, j.target, j.integration, j.actor);
    if (!allowed.ok) fail('permission', allowed.reason);
    if (!PUSHED.includes(from) && !window) {
      progress('intent', { intent: { at: now(), from: j.target, to: candidate } });
      crash('before-push');
      const pushed = push(project, j, candidate);
      crash('after-push');
      if (pushed.ambiguous) fail('ambiguous-update', `git reports ${j.integration} already up to date (${pushed.ambiguous}); this run cannot prove it pushed it`);
      if (pushed.error) fail(tipNow() === j.target ? 'push-failed' : 'target-moved', `the push of ${candidate.slice(0, 12)} to ${j.integration} failed: ${pushed.error}`);
      progress('pushed', { pushProof: pushed.proof });
    }
    if (window) progress('pushed', { reconciled: true, pushProof: { at: now(), from: j.target, to: candidate, reconciled: true } });
    // The ref the acceptance gate reads must contain the candidate before the receipt is written.
    const after = tipNow();
    if (!after || !isAncestor(project, candidate, after)) fail('not-contained', `refs/remotes/origin/${j.integration} at ${after ?? 'none'} does not contain ${candidate}`);
    progress('updated');
    const receipt = {
      task: j.task, type: 'verify', node: 'host', run: runId, actor: actorOf(j.actor, runId), role: 'coordinator',
      integration: j.integration, integrated: candidate, reviewedHead: j.reviewedHead, range: { base: j.target, head: candidate },
      checks, launch: j.launch, ...(j.reconciled && { reconciled: true }),
    };
    const batch = path.join(dir(project), `${runId}.batch.json`);
    fs.writeFileSync(batch, `${JSON.stringify({ message: `Record ${INTEGRATE} run ${runId.slice(0, 8)} for ${j.task}`, receipts: [receipt] }, null, 2)}\n`);
    taskScript(project, ['record-batch', '--file', batch, '--as', j.actor, '--json']);
    progress('recorded', { receipt: batch });
    const stage = taskScript(project, ['status', j.task, '--json']).stage;
    progress('done', { stage });
    return {
      ...record, journal: at.file,
      recorded: { task: j.task, integration: j.integration, candidate, receipts: 1, status: stage, reconciled: j.reconciled, checks: checks.map((c) => `${c.name} ${c.exitCode}`) },
      problems: [...record.problems, ...(stage === 'ACCEPTANCE' ? [] : [`${j.task} is at ${stage} after the verify receipt, not ACCEPTANCE`])],
    };
  });
}
