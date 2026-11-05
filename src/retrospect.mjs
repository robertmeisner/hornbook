// The retrospective: after a verified run or a refused one, hb looks for problems it already knows how to spot,
// keeps a local record of them and files a problem seen twice as an improvement idea. It runs in the hb process,
// never changes a run's verdict and never throws to its caller.
import fs from 'node:fs';
import path from 'node:path';
import { readActive, readRelease } from './project.mjs';
import { exists, readJson, writeFile, writeJson } from './util.mjs';

export const DEFAULT_IMPROVEMENT = { retrospective: 'blocked-only', file_to: 'project' };
export const MODES = ['off', 'blocked-only', 'always'];
export const TARGETS = ['project', 'upstream', 'both'];
const ALLOWED = { retrospective: MODES, file_to: TARGETS };

const FINISHED = ['completed', 'failed', 'cancelled'];
const HISTORY = 20;
const MIN_HISTORY = 3;
const FACTOR = 3;
const SLOW_MS = 15 * 60_000;
const HEAVY_TOKENS = 1_000_000;
// A lock older than this is left over from a process that died; Jev answers within 120 seconds.
const LOCK_STALE_MS = 180_000;

const FRICTION = (p) => path.join(p, '.harness/friction.jsonl');
const STEPS = (p) => path.join(p, '.harness/steps.jsonl');

export function improvementConfig(release) {
  const own = release?.improvement ?? {};
  return Object.fromEntries(Object.entries(DEFAULT_IMPROVEMENT).map(([k, d]) => [k, ALLOWED[k].includes(own[k]) ? own[k] : d]));
}

export const normalizeCause = (s) => String(s ?? '').toLowerCase().replace(/[0-9]/g, 'n').replace(/[^a-z]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 120).replace(/-+$/, '');
export const safeCause = (c) => c.replaceAll(':', '-');

const firstLine = (s) => String(s ?? '').trim().split(/\r?\n/)[0];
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

// [{ detector, cause, title, summary, detail, repro }] for one finished run.
// history(workflow, node) returns the earlier steps of that workflow and node, never the run itself.
export function detect(record, { artifacts = record.artifacts, history = () => [] } = {}) {
  const found = [];
  const nodes = record.nodes ?? {};
  const add = (detector, cause, title, summary, detail) => found.push({ detector, cause, title, summary, detail, repro: REPRO[detector] });
  if (nodes['final-gate'] === 'failed') {
    add('final-gate-failed', 'final-gate-failed', 'The final gate of a run failed', 'A run ended with its final gate failed, so its result was not delivered.',
      firstLine(record.outputs?.['final-gate']) || 'final-gate failed');
  }
  if (record.workflow === 'harness-task' && nodes['review-cycle'] === 'failed') {
    const rounds = Object.keys(nodes).filter((n) => /^review-r\d+$/.test(n) && nodes[n] === 'completed').length;
    add('review-cycle-limit', 'review-cycle-limit', 'A review cycle hit its round limit', 'A task run used every review round and the review still had findings.', `${rounds} review round(s) completed`);
  }
  if (artifacts) {
    let route = null;
    try { route = readJson(path.join(artifacts, 'jev/route.json'), null); } catch { /* unreadable: no finding */ }
    if (route?.route === 'agent') {
      const why = normalizeCause(route.cause ?? 'unknown') || 'unknown';
      add('jev-fallback', `jev-fallback:${why}`, `Jev fell back to the agent: ${why}`, 'A Jev decision could not be made, so the agent decided instead.', firstLine(route.cause ?? 'unknown'));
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

// One process at a time handles a cause, so Jev is asked at most once per cause. Returns the release function.
function lockCause(project, cause) {
  const file = path.join(project, '.harness/retrospective', `${safeCause(cause)}.lock`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const end = Date.now() + LOCK_STALE_MS;
  for (;;) {
    try {
      fs.writeFileSync(file, String(process.pid), { flag: 'wx' });
      return () => fs.rmSync(file, { force: true });
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      let age = 0;
      try { age = Date.now() - fs.statSync(file).mtimeMs; } catch { continue; }
      if (age > LOCK_STALE_MS || Date.now() > end) fs.rmSync(file, { force: true });
      else sleep(100);
    }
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

// Files each finding's cause that has two or more pieces of evidence. Never throws: a failure goes to errors.
export function fileImprovements(project, { findings, config, jev = false, runTask }) {
  const res = { filed: [], alreadyOpen: [], upstream: [], errors: [] };
  const seen = new Set();
  for (const f of findings) {
    if (seen.has(f.cause)) continue;
    seen.add(f.cause);
    if ((groups(readFriction(project)).get(f.cause)?.evidence.length ?? 0) < 2) continue;
    let unlock = null;
    try {
      unlock = lockCause(project, f.cause);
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
      res.errors.push(`${f.cause}: ${firstLine(e.message)}`);
    } finally { unlock?.(); }
  }
  return res;
}

// --- entry points ---

const empty = { findings: [], filed: [], alreadyOpen: [], upstream: [] };

function summaryLine(findings, res) {
  if (res.errors.length) return `retrospective: failed: ${res.errors[0]}`;
  return [`retrospective: ${findings.length} finding(s)${findings.length ? `: ${findings.map((f) => f.cause).join(', ')}` : ''}`,
    ...res.filed.map((x) => `filed ${x.task} for ${x.cause}`),
    ...res.alreadyOpen.map((x) => `already open as ${x.task} (${x.cause})`),
    ...res.upstream.map((p) => `upstream draft ${p}`)].join('; ');
}

// Runs after a run is verified. Returns { line, findings, filed, alreadyOpen, upstream } and, when nothing ran, skipped.
export function afterRun(project, { record, runTask }) {
  try {
    const config = improvementConfig({ improvement: record.settings?.improvement });
    if (config.retrospective === 'off') return { line: 'retrospective: off', skipped: 'off', ...empty };
    // A paused or still active run is looked at only when it has finished, so no partial step joins the history.
    if (!FINISHED.includes(record.status)) return { line: `retrospective: skipped; run is ${record.status}`, skipped: record.status, ...empty };
    appendSteps(project, record);
    if (config.retrospective === 'blocked-only' && record.verdict !== 'blocked') {
      return { line: `retrospective: skipped for a ${record.verdict} run (blocked-only)`, skipped: record.verdict, ...empty };
    }
    const findings = detect(record, { history: (wf, node) => history(project, wf, node, record.run) });
    const at = record.completedAt ?? new Date().toISOString();
    appendFriction(project, findings.map((f) => ({ kind: 'run', cause: f.cause, evidence: record.run, at, detail: f.detail })));
    const res = fileImprovements(project, { findings, config, jev: record.settings?.jev === true, runTask });
    const out = { line: summaryLine(findings, res), findings, filed: res.filed, alreadyOpen: res.alreadyOpen, upstream: res.upstream, ...(res.errors.length && { errors: res.errors }) };
    if (record.artifacts && exists(record.artifacts)) writeJson(path.join(record.artifacts, 'retrospective.json'), out);
    return out;
  } catch (e) {
    return { line: `retrospective: failed: ${firstLine(e.message)}`, error: e.message, ...empty };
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
    const detail = firstLine(err.message);
    appendFriction(project, [{ kind: 'refusal', cause, evidence: `${task ?? workflow}@${at}`, at, detail }]);
    const finding = { detector: 'refusal', cause, title: `A run was refused before it started: ${code}`, summary: `hb run refused to start a run with ${code}.`, detail,
      repro: `Start a run in the state the evidence describes; the run is refused with: ${detail}` };
    const res = fileImprovements(project, { findings: [finding], config, jev: found.release.jev === true, runTask });
    return { line: summaryLine([finding], res), findings: [finding], filed: res.filed, alreadyOpen: res.alreadyOpen, upstream: res.upstream, ...(res.errors.length && { errors: res.errors }) };
  } catch (e) {
    return { line: `retrospective: failed: ${firstLine(e.message)}`, error: e.message, ...empty };
  }
}
