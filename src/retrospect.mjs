// The retrospective: after a verified run or a refused one, hb looks for problems it already knows how to spot,
// keeps a local record of them and files a problem seen twice as an improvement idea. It runs in the hb process,
// never changes a run's verdict and never throws to its caller.
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { oneLine } from '../components/backlog/lib/jev.mjs';
import { readActive, readRelease } from './project.mjs';
import { exists, readJson, writeFile, writeJson } from './util.mjs';

export const DEFAULT_IMPROVEMENT = { retrospective: 'blocked-only', file_to: 'project' };
export const MODES = ['off', 'blocked-only', 'always'];
export const TARGETS = ['project', 'upstream', 'both'];
const ALLOWED = { retrospective: MODES, file_to: TARGETS };

// The harness-task review cycle runs this many rounds: hb_rounds max in components/workflows/harness-task/harness-task.yaml.
// A test reads that file and fails when the two differ.
export const REVIEW_ROUNDS = 3;
const FINISHED = ['completed', 'failed', 'cancelled'];
const HISTORY = 20;
const MIN_HISTORY = 3;
const FACTOR = 3;
const SLOW_MS = 15 * 60_000;
const HEAVY_TOKENS = 1_000_000;

const FRICTION = (p) => path.join(p, '.harness/friction.jsonl');
const STEPS = (p) => path.join(p, '.harness/steps.jsonl');

export function improvementConfig(release) {
  const own = release?.improvement ?? {};
  return Object.fromEntries(Object.entries(DEFAULT_IMPROVEMENT).map(([k, d]) => [k, ALLOWED[k].includes(own[k]) ? own[k] : d]));
}

export const normalizeCause = (s) => String(s ?? '').toLowerCase().replace(/[0-9]/g, 'n').replace(/[^a-z]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 120).replace(/-+$/, '');
export const safeCause = (c) => c.replaceAll(':', '-');

const lines = (file) => (exists(file) ? fs.readFileSync(file, 'utf8').split('\n').flatMap((l) => { try { return l.trim() ? [JSON.parse(l)] : []; } catch { return []; } }) : []);
const append = (file, rows) => {
  if (!rows.length) return;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, rows.map((r) => `${JSON.stringify(r)}\n`).join(''));
};
const median = (xs) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

// --- detectors ---

const REPRO = {
  'final-gate-failed': 'Run a task workflow whose final gate fails, then read the run record: nodes["final-gate"] is "failed".',
  'review-cycle-limit': 'Run a task workflow whose review keeps returning findings until the last review round, then read the run record: review-cycle is "failed".',
  'jev-fallback': 'Turn on Jev, run an adjudication whose Jev call fails, then read jev/route.json in the run artifacts: route is "agent" with this cause.',
  'slow-step': 'Run the workflow named in the cause several times, then compare this step\'s duration and input tokens with the median of the earlier runs.',
};

// [{ detector, cause, title, summary, detail, repro }] for one finished run. Every free-text value passes oneLine first,
// so no finding, event, file or model request carries a secret, an absolute path or an e-mail address.
// history(workflow, node) returns the earlier steps of that workflow and node, never the run itself.
export function detect(record, { artifacts = record.artifacts, history = () => [] } = {}) {
  const found = [];
  const nodes = record.nodes ?? {};
  const add = (detector, cause, title, summary, detail) => found.push({ detector, cause, title, summary, detail, repro: REPRO[detector] });
  if (nodes['final-gate'] === 'failed') {
    add('final-gate-failed', 'final-gate-failed', 'The final gate of a run failed', 'A run ended with its final gate failed, so its result was not delivered.',
      oneLine(record.outputs?.['final-gate']) || 'final-gate failed');
  }
  // The limit is reached only when every configured round completed and the cycle then failed.
  const roundsDone = Array.from({ length: REVIEW_ROUNDS }, (_, i) => nodes[`review-r${i + 1}`] === 'completed').every(Boolean);
  if (record.workflow === 'harness-task' && nodes['review-cycle'] === 'failed' && roundsDone) {
    add('review-cycle-limit', 'review-cycle-limit', 'A review cycle hit its round limit', 'A task run used every review round and the review still had findings.',
      `${REVIEW_ROUNDS} review rounds completed without approval`);
  }
  if (artifacts) {
    let route = null;
    try { route = readJson(path.join(artifacts, 'jev/route.json'), null); } catch { /* unreadable: no finding */ }
    if (route?.route === 'agent') {
      const raw = oneLine(route.cause ?? 'unknown') || 'unknown';
      const why = normalizeCause(raw) || 'unknown';
      add('jev-fallback', `jev-fallback:${why}`, `Jev fell back to the agent: ${why}`, 'A Jev decision could not be made, so the agent decided instead.', raw);
    }
  }
  for (const [node, s] of Object.entries(record.steps ?? {})) {
    const past = history(record.workflow, node);
    if (past.length < MIN_HISTORY) continue;
    const md = median(past.map((e) => e.durationMs).filter(Number.isFinite));
    const mt = median(past.map((e) => e.inputTokens).filter(Number.isFinite));
    const slow = Number.isFinite(s.durationMs) && md !== null && s.durationMs >= Math.max(SLOW_MS, FACTOR * md);
    const heavy = Number.isFinite(s.inputTokens) && mt !== null && s.inputTokens >= Math.max(HEAVY_TOKENS, FACTOR * mt);
    if (!slow && !heavy) continue;
    const parts = [slow && `${Math.round(s.durationMs / 60000)} min against a median of ${Math.round(md / 60000)} min`,
      heavy && `${s.inputTokens} input tokens against a median of ${mt}`].filter(Boolean);
    add('slow-step', `slow-step:${normalizeCause(record.workflow)}:${normalizeCause(node)}`, `Step ${node} of ${record.workflow} ran far above its usual size`,
      'One workflow step took far longer or read far more than it usually does.', parts.join('; '));
  }
  return found;
}

// --- local stores ---

// One line per completed step of a finished run; a run and node already there is skipped.
export function appendSteps(project, record) {
  const have = new Set(lines(STEPS(project)).map((e) => `${e.run}\0${e.node}`));
  append(STEPS(project), Object.entries(record.steps ?? {}).filter(([node]) => !have.has(`${record.run}\0${node}`)).map(([node, s]) => ({
    run: record.run, workflow: record.workflow, node, durationMs: s.durationMs ?? null, inputTokens: s.inputTokens ?? null, at: s.at ?? record.startedAt ?? null,
  })));
}

// The last 20 steps of workflow and node that started before excludeRun's own step, by time, never excludeRun itself.
export function history(project, workflow, node, excludeRun) {
  const all = lines(STEPS(project)).filter((e) => e.workflow === workflow && e.node === node);
  const cutoff = all.find((e) => e.run === excludeRun)?.at ?? null;
  return all.filter((e) => e.run !== excludeRun && (cutoff === null || (typeof e.at === 'string' && e.at < cutoff)))
    .sort((a, b) => String(a.at ?? '').localeCompare(String(b.at ?? ''))).slice(-HISTORY);
}

export const readFriction = (project) => lines(FRICTION(project));

// Events { kind: run|refusal|judged|filed, cause, evidence, at, detail }; one with the same kind, cause and evidence is skipped.
export function appendFriction(project, events) {
  const have = new Set(readFriction(project).map((e) => `${e.kind}\0${e.cause}\0${e.evidence}`));
  const fresh = [];
  for (const e of events) {
    const key = `${e.kind}\0${e.cause}\0${e.evidence}`;
    if (have.has(key)) continue;
    have.add(key);
    fresh.push(e);
  }
  append(FRICTION(project), fresh);
}

// cause -> { evidence: [{ evidence, at, detail }], judged, filed }; only run and refusal events count as evidence.
export function groups(events) {
  const out = new Map();
  for (const e of events) {
    if (!out.has(e.cause)) out.set(e.cause, { evidence: [], judged: null, filed: null });
    const g = out.get(e.cause);
    if (e.kind === 'run' || e.kind === 'refusal') { if (!g.evidence.some((x) => x.evidence === e.evidence)) g.evidence.push({ evidence: e.evidence, at: e.at, detail: e.detail }); }
    else if (e.kind === 'judged') g.judged ??= e;
    else if (e.kind === 'filed') g.filed ??= e;
  }
  return out;
}

// --- filing ---

const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
// How long a filing waits for a live process that holds the cause's lock before it reports the cause as busy.
const LOCK_WAIT_MS = 10 * 60_000;
const readText = (file) => { try { return fs.readFileSync(file, 'utf8'); } catch { return null; } };
const holderOf = (text) => { try { const h = JSON.parse(text); return Number.isInteger(h?.pid) && typeof h.token === 'string' ? h : null; } catch { return null; } };
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };

// The lock is a file holding { pid, token }. It is linked into place whole, so no reader sees a partial lock.
function acquire(file, token) {
  const tmp = `${file}.${token}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ pid: process.pid, token }));
  try { fs.linkSync(tmp, file); return true; } catch (e) { if (e.code === 'EEXIST') return false; throw e; } finally { fs.rmSync(tmp, { force: true }); }
}

// Moves the lock aside before it is removed, so a lock that another process has just written is never deleted.
function reclaim(file, text) {
  const aside = `${file}.${randomUUID()}.gone`;
  try { fs.renameSync(file, aside); } catch { return; }
  if (readText(aside) === text) { fs.rmSync(aside, { force: true }); return; }
  try { fs.linkSync(aside, file); } catch { /* the path was taken again by its new owner, which keeps it */ }
  fs.rmSync(aside, { force: true });
}

// Returns the function that releases the lock, or null when a live process still holds it after waitMs. A live owner
// keeps its lock however old it is; a lock whose owner has gone is reclaimed; a process releases only its own lock.
function lockCause(project, cause, waitMs = LOCK_WAIT_MS) {
  const file = path.join(project, '.harness/retrospective', `${safeCause(cause)}.lock`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const token = `${process.pid}-${randomUUID()}`;
  const end = Date.now() + waitMs;
  let reclaims = 0;
  for (;;) {
    if (acquire(file, token)) return () => { if (holderOf(readText(file) ?? '')?.token === token) fs.rmSync(file, { force: true }); };
    const text = readText(file);
    const held = text === null ? null : holderOf(text);
    // A reclaimed lock is retried at once, so a dead owner does not cost the wait; the count bounds a reclaim that keeps failing.
    if (text !== null && !(held && alive(held.pid)) && reclaims < 5) { reclaims += 1; reclaim(file, text); continue; }
    if (Date.now() >= end) return null;
    sleep(100);
  }
}

const evidenceLines = (g) => g.evidence.map((e) => `- ${e.evidence} ${String(e.at ?? '').slice(0, 10) || 'unknown date'} ${e.detail ?? ''}`.trimEnd());

function body(f, g) {
  return [`${f.summary} The harness saw this in ${g.evidence.length} runs or refusals, so it is filed for the product owner to triage.`, '',
    'Evidence:', ...evidenceLines(g), '', `Cause: ${f.cause}`, ''].join('\n');
}

function draft(f, g) {
  return [`# ${f.title}`, '', '## Summary', '', f.summary, '', '## Evidence', '', ...evidenceLines(g), '', '## Minimal reproduction', '', f.repro ?? 'See the evidence above.', ''].join('\n');
}

// Files each finding's cause that has two or more pieces of evidence. Never throws: a failure goes to errors, and a cause
// another live process is filing goes to busy.
export function fileImprovements(project, { findings, config, jev = false, runTask, lockWaitMs }) {
  const res = { filed: [], alreadyOpen: [], upstream: [], busy: [], errors: [] };
  const seen = new Set();
  for (const f of findings) {
    if (seen.has(f.cause)) continue;
    seen.add(f.cause);
    if ((groups(readFriction(project)).get(f.cause)?.evidence.length ?? 0) < 2) continue;
    let unlock = null;
    try {
      unlock = lockCause(project, f.cause, lockWaitMs);
      if (!unlock) { res.busy.push(f.cause); continue; }
      // Read again under the lock: another process may have filed or judged this cause meanwhile.
      const g = groups(readFriction(project)).get(f.cause);
      if (g.filed) { res.alreadyOpen.push({ cause: f.cause, task: g.filed.evidence }); continue; }
      if (g.judged || g.evidence.length < 2) continue;
      if (config.file_to !== 'project') {
        const file = path.join(project, '.harness/upstream', `${safeCause(f.cause)}.md`);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        try { fs.writeFileSync(file, draft(f, g), { flag: 'wx' }); } catch (e) { if (e.code !== 'EEXIST') throw e; }
        res.upstream.push(file);
      }
      if (config.file_to === 'upstream') continue;
      const file = path.join(project, '.harness/retrospective', `${safeCause(f.cause)}.md`);
      writeFile(file, body(f, g));
      const out = runTask(['improvement', '--title', f.title, '--body', file, '--cause', f.cause, '--run', g.evidence.map((e) => e.evidence).join(','),
        '--as', 'hb:retrospective', '--json', ...(jev ? ['--judge'] : [])]);
      const at = new Date().toISOString();
      if (out?.filed || out?.reason === 'duplicate') {
        appendFriction(project, [{ kind: 'filed', cause: f.cause, evidence: out.task, at, detail: out.filed ? 'filed' : 'duplicate' }]);
        (out.filed ? res.filed : res.alreadyOpen).push({ cause: f.cause, task: out.task });
        if (out.jevFallback) appendFriction(project, [{ kind: 'judged', cause: f.cause, evidence: f.cause, at, detail: 'jev-fallback:retrospective' }]);
      } else if (out?.reason === 'judged-task') {
        appendFriction(project, [{ kind: 'judged', cause: f.cause, evidence: f.cause, at, detail: `task:${out.task ?? 'none'}` }]);
      } else throw new Error(`unexpected answer from task improvement: ${JSON.stringify(out)}`);
    } catch (e) {
      res.errors.push(`${f.cause}: ${oneLine(e.message)}`);
    } finally { unlock?.(); }
  }
  return res;
}

// --- entry points ---

const none = () => ({ findings: [], filed: [], alreadyOpen: [], upstream: [], busy: [] });

function summaryLine(findings, res) {
  const head = res.errors.length ? `retrospective: failed: ${res.errors[0]}`
    : `retrospective: ${findings.length} finding(s)${findings.length ? `: ${findings.map((f) => f.cause).join(', ')}` : ''}`;
  return [head,
    ...res.filed.map((x) => `filed ${x.task} for ${x.cause}`),
    ...res.alreadyOpen.map((x) => `already open as ${x.task} (${x.cause})`),
    ...res.busy.map((c) => `${c} is being filed by another process`),
    ...res.upstream.map((p) => `upstream draft ${p}`)].join('; ');
}

// Runs after a run is verified. Returns { line, findings, filed, alreadyOpen, upstream, busy } and, when nothing ran, skipped.
// A run whose starting release cannot be read has no setting, so nothing is written for it.
export function afterRun(project, { record, runTask }) {
  try {
    if (!record.settings?.improvement) return { line: 'retrospective: skipped; the starting release of this run is not readable', skipped: 'no-release', ...none() };
    const config = improvementConfig({ improvement: record.settings.improvement });
    if (config.retrospective === 'off') return { line: 'retrospective: off', skipped: 'off', ...none() };
    // A paused or still active run is looked at only when it has finished, so no partial step joins the history.
    if (!FINISHED.includes(record.status)) return { line: `retrospective: skipped; run is ${record.status}`, skipped: record.status, ...none() };
    appendSteps(project, record);
    if (config.retrospective === 'blocked-only' && record.verdict !== 'blocked') {
      return { line: `retrospective: skipped for a ${record.verdict} run (blocked-only)`, skipped: record.verdict, ...none() };
    }
    const findings = detect(record, { history: (wf, node) => history(project, wf, node, record.run) });
    const at = record.completedAt ?? new Date().toISOString();
    appendFriction(project, findings.map((f) => ({ kind: 'run', cause: f.cause, evidence: record.run, at, detail: f.detail })));
    const res = fileImprovements(project, { findings, config, jev: record.settings.jev === true, runTask });
    const out = { line: summaryLine(findings, res), findings, filed: res.filed, alreadyOpen: res.alreadyOpen, upstream: res.upstream, busy: res.busy, ...(res.errors.length && { errors: res.errors }) };
    if (record.artifacts && exists(record.artifacts)) writeJson(path.join(record.artifacts, 'retrospective.json'), out);
    return out;
  } catch (e) {
    return { line: `retrospective: failed: ${oneLine(e.message)}`, error: oneLine(e.message), ...none() };
  }
}

// Records a refused run start under the active release's setting. Never throws, so the caller rethrows the original error.
export function recordRefusal(project, err, { workflow, task, runTask, now = () => new Date() } = {}) {
  try {
    const code = err?.refusal;
    if (!code) return { skipped: 'no-cause' };
    const id = readActive(project).release;
    const found = id ? readRelease(project, id) : { missing: true };
    if (!found.release) return { skipped: 'no-release' };
    const config = improvementConfig(found.release);
    if (config.retrospective === 'off') return { skipped: 'off' };
    const at = now().toISOString();
    const cause = `refusal:${code}`;
    const detail = oneLine(err.message);
    appendFriction(project, [{ kind: 'refusal', cause, evidence: `${oneLine(task ?? workflow)}@${at}`, at, detail }]);
    const finding = { detector: 'refusal', cause, title: `A run was refused before it started: ${code}`, summary: `hb run refused to start a run with ${code}.`, detail,
      repro: `Start a run in the state the evidence describes; the run is refused with: ${detail}` };
    const res = fileImprovements(project, { findings: [finding], config, jev: found.release.jev === true, runTask });
    return { line: summaryLine([finding], res), findings: [finding], filed: res.filed, alreadyOpen: res.alreadyOpen, upstream: res.upstream, busy: res.busy, ...(res.errors.length && { errors: res.errors }) };
  } catch (e) {
    return { line: `retrospective: failed: ${oneLine(e.message)}`, error: oneLine(e.message), ...none() };
  }
}
