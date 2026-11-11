// Jev decisions: launcher calls, adjudication requests packed under the limit and merged back, acceptance
// requests, and answer conversion. Jev reads only what a request carries; nothing here reads or writes the service key.
import { spawn, spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DETACHED, endTree, runTimed, whenReady } from './process-tree.mjs';

export const ALIAS = 'jev-latest';
// An estimate, not a token count. Jev documents a limit of 32,000 tokens for the shared state plus the longest
// question. This value assumes three characters per token, which is not measured here. The whole request is
// measured, which leaves some margin over that state and question, but that is not a token guarantee: dense or
// non-English text can take more than three characters per token, so a request inside this limit can still be refused.
export const MAX_REQUEST_CHARS = 96_000;
export const MAX_FILE_CHARS = 20_000;
export const TIMEOUT_MS = 120_000;
// A lease records its owner's own deadline: the owner's Jev timeout plus this margin for the work around the call.
export const LEASE_MARGIN_MS = 60_000;

const DISPOSITIONS = {
  accepted: 'the finding is right and needs a repair, which an independent recheck will confirm later',
  rejected: 'the finding is wrong or does not apply, and the reason says why',
  deferred: 'the finding cannot be settled now; a deferred finding keeps blocking the next gate',
};

// The launcher is a machine-local program holding the key; the harness never reads or copies it. HB_JEV_LAUNCHER
// names it; otherwise it is the shared install under LOCALAPPDATA. With neither set there is no launcher: null, never
// a path that depends on the working directory (DH-202).
export function launcher(env = process.env) {
  if (env.HB_JEV_LAUNCHER) return env.HB_JEV_LAUNCHER;
  return env.LOCALAPPDATA ? path.join(env.LOCALAPPDATA, 'Jev', 'bin', 'jev.mjs') : null;
}
const NO_LAUNCHER = 'Jev launcher is not configured: set HB_JEV_LAUNCHER to the full path of the launcher file (jev.mjs); where LOCALAPPDATA is set the default is Jev/bin/jev.mjs under it';
const launcherProblem = (file) => (!file ? NO_LAUNCHER : fs.existsSync(file) ? null : `Jev launcher not found at ${file}`);

// HB_JEV_TIMEOUT_MS shortens the wait for tests and for a machine whose launcher hangs.
export function timeoutFrom(env = process.env) {
  const raw = env.HB_JEV_TIMEOUT_MS;
  if (raw === undefined || raw === '') return TIMEOUT_MS;
  if (!/^[1-9]\d*$/.test(raw)) throw new Error(`HB_JEV_TIMEOUT_MS must be a positive whole number of milliseconds, not "${raw}"`);
  return Number(raw);
}

// Calls `node <launcher> decide|decide-images <absolute request> --live`. Exit 2 is an answer whose
// decisions need review; exit 1, no JSON, a timeout or a spawn failure is a cause the caller falls back on.
// `started` is false only when no process was spawned, so a missing launcher is not a call.
export function callJev(route, requestFile, env = process.env, { timeout = timeoutFrom(env), cwd } = {}) {
  const file = launcher(env);
  const missing = launcherProblem(file);
  if (missing) return { ok: false, started: false, cause: missing };
  // The timeout ends the launcher and what it started (DH-154). A gate stops its launcher through callJevAsync instead.
  const res = runTimed(process.execPath, [file, route, path.resolve(requestFile), '--live'], {
    cwd, env, encoding: 'utf8', timeout, maxBuffer: 1 << 28, windowsHide: true,
  });
  return { ...answerOf(res, timeout), started: true };
}

// The same call as callJev, asynchronous. track is given the launcher while it runs and null once the call has settled, so a
// stop of the gate can end it (DH-154). The timeout ends the launcher's tree and settles the call at once, whatever its
// descendants still hold open; output over the cap is an ENOBUFS error, as runTimed reports it.
export function callJevAsync(route, requestFile, env = process.env, { timeout = timeoutFrom(env), cwd, track = () => {} } = {}) {
  const file = launcher(env);
  const missing = launcherProblem(file);
  if (missing) return Promise.resolve({ ok: false, started: false, cause: missing });
  return new Promise((resolve) => {
    const c = spawn(process.execPath, [file, route, path.resolve(requestFile), '--live'], { cwd, env, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true, detached: DETACHED });
    const out = [];
    let size = 0;
    let settled = false;
    const settle = (res) => {
      if (settled) return;
      settled = true;
      cancelReady();
      clearTimeout(timer);
      track(null);
      resolve({ ...answerOf(res, timeout), started: true });
    };
    let timer;
    // Test seam (DH-224): with HB_TEST_READY_FILE naming a file the launcher or its descendant writes, the timeout starts
    // once that file exists, so a launcher still starting under load is not ended before the test can see what it started.
    const cancelReady = whenReady(env.HB_TEST_READY_FILE, () => {
      if (!settled) timer = setTimeout(() => { c.stdout.destroy(); endTree(c, { graceMs: 0 }); settle({ error: { code: 'ETIMEDOUT' } }); }, timeout);
    });
    c.stdout.on('data', (d) => {
      size += d.length;
      if (size > 1 << 28) {
        c.stdout.destroy();
        endTree(c, { graceMs: 0 });
        settle({ error: Object.assign(new Error('stdout maxBuffer length exceeded'), { code: 'ENOBUFS' }) });
        return;
      }
      out.push(d);
    });
    c.on('error', (e) => settle({ error: e }));
    c.on('close', (status, signal) => settle({ status, signal, stdout: Buffer.concat(out).toString('utf8') }));
    track(c);
  });
}

function answerOf(res, timeout) {
  if (res.error?.code === 'ETIMEDOUT' || res.signal) return { ok: false, cause: `Jev did not answer within ${timeout} ms` };
  if (res.error) return { ok: false, cause: `cannot start Jev: ${res.error.message}` };
  let response;
  try { response = JSON.parse((res.stdout ?? '').trim()); } catch {
    return { ok: false, cause: `Jev exited ${res.status} without printing an answer` };
  }
  if (response?.error) return { ok: false, cause: `Jev failed: ${response.error}` };
  if (!response?.decisions || typeof response.decisions !== 'object') return { ok: false, cause: 'Jev answered without decisions' };
  return { ok: true, model: response.model, decisions: response.decisions, response };
}

// The files a code finding names, read at the commit it was found at. A path counts as a whole token,
// optionally followed by :<line>. Binary files are skipped and long text is capped, keeping a request small.
export function codeFilesAt(repo, head, text) {
  if (!head) return [];
  const listing = spawnSync('git', ['ls-tree', '-r', '--name-only', head], { cwd: repo, encoding: 'utf8', maxBuffer: 1 << 28, windowsHide: true });
  if (listing.status !== 0) return [];
  const files = [];
  for (const p of listing.stdout.split('\n').map((l) => l.trim()).filter(Boolean)) {
    if (!namesPath(text, p)) continue;
    const blob = spawnSync('git', ['show', `${head}:${p}`], { cwd: repo, maxBuffer: 1 << 28, windowsHide: true });
    if (blob.status !== 0 || blob.stdout.includes(0)) continue;
    const whole = blob.stdout.toString('utf8');
    files.push({ path: p, text: whole.length > MAX_FILE_CHARS ? `${whole.slice(0, MAX_FILE_CHARS)}\n… (truncated)` : whole });
  }
  return files;
}

const namesPath = (text, p) => new RegExp(`(^|[^\\w./-])${p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w./-])`).test(text);

// The repository paths a finding names for an absence check. Only whole tokens inside backtick code spans or
// Markdown link labels count, so prose and link destinations never become a claim; anything ambiguous is
// refused rather than guessed. Strips a trailing :<line>.
export function namedPaths(text) {
  const paths = [];
  const seen = new Set();
  const scan = (region) => {
    for (const token of region.split(/\s+/)) {
      const p = repoPathToken(token);
      if (p && !seen.has(p)) { seen.add(p); paths.push(p); }
    }
  };
  for (const m of String(text ?? '').matchAll(/`([^`\n]+)`/g)) scan(m[1]);
  for (const m of String(text ?? '').matchAll(/\[([^\]\n]+)\]\([^)\n]*\)/g)) scan(m[1]);
  return paths;
}

function repoPathToken(token) {
  const t = token.replace(/:\d+$/, '');
  if (!t || t.includes('\\') || t.startsWith('/') || t.includes('://')) return null;
  const parts = t.split('/');
  if (parts.length < 2) return null;
  if (parts.some((c) => !c || c === '.' || c === '..' || !/^[A-Za-z0-9._-]+$/.test(c))) return null;
  // A dotted first component that reads as a host name is URL-like, not a repository directory.
  if (/^[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/.test(parts[0])) return null;
  const base = parts.at(-1);
  const dot = base.lastIndexOf('.');
  if (dot <= 0 || dot === base.length - 1) return null;
  return t;
}

// Resolves a finding's reviewed head to its full commit object ID. A missing, malformed or unresolvable head
// is a cause the caller falls back on, never evidence of absence.
export function resolveCommit(repo, head) {
  const h = typeof head === 'string' ? head.trim() : '';
  if (!/^[0-9a-f]{7,64}$/i.test(h)) return { ok: false, cause: `reviewed head ${h || '(none)'} is not a commit id` };
  const res = spawnSync('git', ['rev-parse', '--verify', '--quiet', `${h}^{commit}`], { cwd: repo, encoding: 'utf8', windowsHide: true });
  const commit = res.status === 0 ? res.stdout.trim() : '';
  return commit ? { ok: true, commit } : { ok: false, cause: `reviewed head ${h} is not available` };
}

// Whether path is in the tree of commit. An empty listing is absence; a Git failure is a cause, so it is never
// mistaken for absence.
export function absentAt(repo, commit, file) {
  const res = spawnSync('git', ['ls-tree', '-z', '--full-tree', commit, '--', file], { cwd: repo, encoding: 'utf8', maxBuffer: 1 << 28, windowsHide: true });
  if (res.status !== 0) return { ok: false, cause: `git ls-tree failed for ${file}` };
  return { ok: true, absent: res.stdout === '' };
}

// The evidence artifact for a verified absent commit/path pair: its name is SHA-256 over the full commit ID, a
// NUL byte and the exact path, so identical pairs share it and distinct pairs cannot collide.
export function absenceArtifact(commit, file) {
  const hash = createHash('sha256').update(`${commit}\0${file}`, 'utf8').digest('hex');
  return { ref: `evidence/absence/${hash}.json`, text: `${JSON.stringify({ commit, path: file, absent: true })}\n` };
}

// The size that counts toward MAX_REQUEST_CHARS, without image data.
export function requestSize(request) {
  const assets = request.assets ? Object.fromEntries(Object.keys(request.assets).map((k) => [k, {}])) : undefined;
  return JSON.stringify({ ...request, ...(assets && { assets }) }).length;
}

export const ADJUDICATION_GOAL = 'Propose one disposition (accepted, rejected or deferred) for every open finding, citing the evidence that settles it.';

// findings: [{ index, receipt, finding, severity, text, cites: [{ ref, text }] }]; cites[0] is the task. index is the
// finding's position in the whole run, so its questions d<i> and c<i> keep their ids in every request and answers merge by id.
// Each text is sent once: the task in task, every other cited text in evidence, however many findings cite it.
export function adjudicationRequest({ task, findings }) {
  const evidence = new Map();
  for (const f of findings) {
    for (const c of f.cites) if (c.ref !== task.ref && !evidence.has(c.ref)) evidence.set(c.ref, { ref: c.ref, text: c.text });
  }
  const state = {
    goal: ADJUDICATION_GOAL,
    task: { ref: task.ref, text: task.text },
    evidence: [...evidence.values()],
    findings: findings.map((f) => ({
      receipt: f.receipt,
      finding: f.finding,
      severity: f.severity,
      text: f.text,
      cites: f.cites.map((c) => c.ref),
    })),
  };
  const questions = {};
  for (const f of findings) {
    const key = `${f.receipt}#${f.finding}`;
    questions[`d${f.index}`] = {
      type: 'choice',
      instructions: `Decide finding ${key}. Choose exactly one disposition: ${Object.entries(DISPOSITIONS).map(([k, v]) => `${k} means ${v}`).join('; ')}.`,
      criteria: { ...DISPOSITIONS },
    };
    questions[`c${f.index}`] = {
      type: 'choice',
      instructions: `Choose the single reference that best settles finding ${key}. Choose only one of the candidate labels; it is cited as the finding's evidence.`,
      criteria: Object.fromEntries(f.cites.map((c) => [c.ref, c.ref])),
    };
  }
  return { request: { model: ALIAS, state, questions } };
}

// criteria: [{ text }]; receipts: [{ ref, type, text }]; images: [{ ref, format, data_base64 }].
// Images are assets through decide-images, and each asset id is named in the state.
export function acceptanceRequest({ goal, task, summary = '', criteria, receipts, images = [] }) {
  const assets = {};
  const imageState = images.map((img, k) => {
    const id = `image-${k + 1}`;
    assets[id] = { type: 'image', format: img.format, data_base64: img.data_base64 };
    return { ref: img.ref, asset: id };
  });
  const state = {
    goal,
    task: { ref: task.ref, text: task.text },
    ...(summary && { summary }),
    criteria: criteria.map((c) => c.text),
    receipts: receipts.map((r) => ({ ref: r.ref, type: r.type, text: r.text })),
    ...(imageState.length && { images: imageState }),
  };
  const candidates = [task.ref, ...receipts.map((r) => r.ref), ...images.map((i) => i.ref)];
  const questions = {};
  criteria.forEach((c, i) => {
    questions[`m${i}`] = {
      type: 'noul',
      instructions: `Is acceptance criterion #${i + 1} met by the task and the receipts in state? true means it is met, false means it is not.`,
    };
    questions[`c${i}`] = {
      type: 'choice',
      instructions: `Choose the single reference that best shows whether acceptance criterion #${i + 1} is met. Choose only one of the candidate labels.`,
      criteria: Object.fromEntries(candidates.map((ref) => [ref, ref])),
    };
  });
  const request = { model: ALIAS, state, questions, ...(imageState.length && { assets }) };
  return { request, route: imageState.length ? 'decide-images' : 'decide' };
}

// The agent's proposal shape, built only from Jev's answers. The reason is deterministic: Jev returns no prose.
export function toProposalOutput(findings, decisions, { model }) {
  return {
    findings: findings.map((f, i) => {
      const d = decisions[`d${i}`] ?? {};
      const c = decisions[`c${i}`] ?? {};
      return {
        receipt: f.receipt,
        finding: f.finding,
        disposition: d.value,
        reason: `Jev ${model} answered ${d.value} over the handed evidence (p=${d.probability}, margin=${d.margin})`,
        evidence: typeof c.value === 'string' && c.value.trim() ? [c.value] : [],
      };
    }),
  };
}

export const needsReview = (decisions, indices) => indices.flatMap((i) => [`d${i}`, `c${i}`])
  .filter((id) => decisions[id]?.status !== 'selected');

// Packs the findings, in order, into consecutive requests of at most MAX_REQUEST_CHARS. A finding that is over the
// limit alone is returned instead, so the caller stops before any call. Adding a finding never makes a request
// smaller, so filling each request in turn is enough.
export function packFindings({ task, findings }) {
  const sized = (group) => requestSize(adjudicationRequest({ task, findings: group }).request);
  const groups = [];
  for (const f of findings) {
    const alone = sized([f]);
    if (alone > MAX_REQUEST_CHARS) return { oversize: { finding: f, size: alone } };
    const last = groups.at(-1);
    if (last && sized([...last, f]) <= MAX_REQUEST_CHARS) last.push(f);
    else groups.push([f]);
  }
  return { groups };
}

// Asks Jev about every finding, in as many consecutive requests as the limit needs, and merges the answers by their
// own question ids. It stops at the first call that fails or names another model and, with stopOnReview, at the first
// request that leaves a decision unselected. progress.requests counts the calls started, failed ones included; the caller
// reads it even when a later step throws. Request and response files are written to dir.
function* adjudicationSteps({ task, findings, dir, stopOnReview, progress }) {
  if (!findings.length) return { ok: false, cause: 'there is no open finding to ask Jev about' };
  const packed = packFindings({ task, findings: findings.map((f, index) => ({ ...f, index })) });
  if (packed.oversize) {
    const { finding: f, size } = packed.oversize;
    return { ok: false, cause: `finding ${f.receipt}#${f.finding} alone needs ${size} characters, over the limit of ${MAX_REQUEST_CHARS}` };
  }
  fs.mkdirSync(dir, { recursive: true });
  const decisions = {};
  let model;
  for (const [k, group] of packed.groups.entries()) {
    const suffix = k === 0 ? '' : `-${k + 1}`;
    const indices = group.map((f) => f.index);
    const requestFile = path.join(dir, `request${suffix}.json`);
    fs.writeFileSync(requestFile, JSON.stringify(adjudicationRequest({ task, findings: group }).request));
    const res = yield requestFile;
    if (res.started) progress.requests += 1;
    if (!res.ok) return { ok: false, cause: res.cause };
    if (typeof res.model !== 'string' || !res.model.trim()) return { ok: false, cause: 'Jev answered without naming its model' };
    if (model !== undefined && res.model !== model) return { ok: false, cause: `Jev answered with ${res.model} after ${model}; a run uses one model` };
    model = res.model;
    fs.writeFileSync(path.join(dir, `response${suffix}.json`), `${JSON.stringify(res.response, null, 2)}\n`);
    const open = needsReview(res.decisions, indices);
    if (open.length && stopOnReview) return { ok: false, cause: `Jev needs review on ${open.join(', ')}` };
    for (const i of indices) for (const id of [`d${i}`, `c${i}`]) decisions[id] = res.decisions[id];
  }
  return { ok: true, model, decisions };
}

// The steps above with the synchronous call, as the backlog task makes it.
export function askAdjudication({ env = process.env, ...args }) {
  const steps = adjudicationSteps(args);
  let step = steps.next();
  while (!step.done) step = steps.next(callJev('decide', step.value, env));
  return step.value;
}

// The same steps with the asynchronous call, so a stop of the gate ends the launcher while it runs (DH-154).
export async function askAdjudicationAsync({ env = process.env, track, ...args }) {
  const steps = adjudicationSteps(args);
  let step = steps.next();
  while (!step.done) step = steps.next(await callJevAsync('decide', step.value, env, { track }));
  return step.value;
}

export function adjudicationAnswers(findings, decisions) {
  return findings.map((f, i) => {
    const d = decisions[`d${i}`] ?? {};
    const c = decisions[`c${i}`] ?? {};
    return { receipt: f.receipt, finding: f.finding, disposition: d.value, status: d.status, probability: d.probability, margin: d.margin, reference: c.value };
  });
}

export function acceptanceAnswers(criteria, decisions) {
  return criteria.map((c, i) => {
    const m = decisions[`m${i}`] ?? {};
    const r = decisions[`c${i}`] ?? {};
    return { n: i + 1, met: m.value === true, status: m.status, probability: m.probability, reference: r.value };
  });
}

// An improvement idea: is it a harness problem or a task's own, and does an open task already cover it?
// open: [{ id, title }] in ordinal order; at most the first 40 are choices, and with none the second question is not asked.
export function improvementRequest({ idea, open }) {
  const choices = open.slice(0, 40);
  const state = { idea: { title: idea.title, cause: idea.cause, text: idea.text }, open: choices.map((t) => ({ id: t.id, title: t.title })) };
  const questions = {
    kind: {
      type: 'choice',
      instructions: 'Is the idea in state a problem of the harness itself, or a problem of one task\'s own work? Choose harness or task.',
      criteria: {
        harness: 'the harness itself (its workflows, scripts, rules or defaults) causes the problem, and improving the harness would prevent it',
        task: 'the problem belongs to one task\'s own work and is fixed inside that task',
      },
    },
  };
  if (choices.length) {
    questions.task = {
      type: 'choice',
      instructions: 'Which open task in state already covers the idea? Choose none when no open task covers it.',
      criteria: { none: 'no open task covers the idea', ...Object.fromEntries(choices.map((t) => [t.id, t.title || t.id])) },
    };
  }
  return { request: { model: ALIAS, state, questions } };
}

// { verdict: harness|task, task: <id>|null, status, probability }; task is null when the question was not asked or none won.
// With the request's questions, null unless every asked question has a selected answer among its own choices,
// so a missing, unsettled or unknown answer never counts as a judgement.
// One improvement cause is judged by two write-once files in .harness/retrospective, so no writer replaces another's record.
// The lease, leasePath, is published before Jev is asked: { pending, pid, at, until }. It is in flight while its pid is alive
// and now is before until, the deadline its owner set from its own Jev timeout plus LEASE_MARGIN_MS. A reader's timeout never
// enters the test, so every reader judges the same lease. The outcome, judgementPath, is published once after the answer: { verdict, task } when
// Jev answered, or { fallback: true }. A lease that is not in flight is settled by a fallback outcome, so Jev is never asked
// twice for one cause. Whoever publishes the outcome first decides it; a later writer, even one that asked Jev, reads that
// outcome and changes nothing.
const judgementName = (cause) => `judgement-${createHash('sha256').update(cause).digest('hex').slice(0, 16)}`;
export const judgementPath = (project, cause) => path.join(project, '.harness/retrospective', `${judgementName(cause)}.json`);
export const leasePath = (project, cause) => path.join(project, '.harness/retrospective', `${judgementName(cause)}.lease.json`);

// A record in a file, or null when the file is missing or does not read as an object.
function readRecord(file) {
  try {
    const v = JSON.parse(fs.readFileSync(file, 'utf8'));
    return v && typeof v === 'object' ? v : null;
  } catch {
    return null;
  }
}

// Publishes a record as a whole file, failing when the name exists (the takeClaim pattern): false when it exists.
function publishExclusive(file, record, beforeLink = () => {}) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${randomUUID()}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(record)}\n`, { flag: 'wx' });
  try {
    beforeLink();
    fs.linkSync(tmp, file);
    return true;
  } catch (e) {
    if (e.code === 'EEXIST') return false;
    throw e;
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

// Whether a process with this pid exists. A pid that is not a number, or this process, is no other live process.
function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid === process.pid) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}

const inFlight = (lease, now) => Number.isInteger(lease.pid) && pidAlive(lease.pid) && now < Date.parse(lease.until);

// The published outcome of a cause, or null while none is published. A file that does not read as an outcome is a fallback.
function outcomeOf(project, cause) {
  const file = judgementPath(project, cause);
  if (!fs.existsSync(file)) return null;
  const j = readRecord(file);
  return j && (j.fallback === true || typeof j.verdict === 'string') ? j : { fallback: true };
}

// { judged } with { verdict, task } or { fallback: true }, or { inFlight: true } while another attempt is asking Jev.
// ask(request) returns { verdict, task } or null, and a throw counts as null. now is epoch milliseconds; timeoutMs is the Jev
// timeout this attempt's ask uses, which sets the lease's deadline. beforePublish runs after this attempt has checked that no
// lease exists and written its lease under a temporary name, just before the lease is linked in: the point where two
// attempts race, so a test can interleave another attempt there.
export function judgeCause(project, cause, { request, ask, now = Date.now(), timeoutMs = TIMEOUT_MS, beforePublish = () => {} }) {
  const settle = (value) => (publishExclusive(judgementPath(project, cause), value)
    ? { judged: value } : { judged: outcomeOf(project, cause) });
  for (;;) {
    const judged = outcomeOf(project, cause);
    if (judged) return { judged };
    const lease = leasePath(project, cause);
    if (fs.existsSync(lease)) {
      const l = readRecord(lease);
      return l && inFlight(l, now) ? { inFlight: true } : settle({ fallback: true });
    }
    const until = new Date(now + timeoutMs + LEASE_MARGIN_MS).toISOString();
    if (publishExclusive(lease, { pending: true, pid: process.pid, at: new Date(now).toISOString(), until }, beforePublish)) break;
  }
  let answer = null;
  try { answer = ask(request); } catch { answer = null; }
  return settle(answer ? { verdict: answer.verdict, task: answer.task } : { fallback: true });
}

export function improvementAnswers(decisions, questions) {
  if (questions && !Object.entries(questions).every(([q, spec]) => decisions?.[q]?.status === 'selected' && Object.hasOwn(spec.criteria, String(decisions[q].value)))) return null;
  const kind = decisions.kind ?? {};
  const t = decisions.task;
  return { verdict: kind.value, task: t && t.value !== 'none' ? t.value : null, status: kind.status, probability: kind.probability };
}

// The evidence policy: text the harness records as evidence or sends to Jev passes through scrub or oneLine first, so
// secrets, absolute paths and e-mail addresses are replaced by <secret>, <path> and <email> before anything is written.
const SECRETS = [
  [/\b(?:sk|pk|rk)[-_][A-Za-z0-9_-]{12,}/g, '<secret>'],
  [/\b(?:gh[pousr]_|github_pat_)[A-Za-z0-9_]{16,}/g, '<secret>'],
  [/\bAKIA[0-9A-Z]{16}\b/g, '<secret>'],
  [/\bxox[abprs]-[A-Za-z0-9-]{10,}/g, '<secret>'],
  [/\bAIza[0-9A-Za-z_-]{30,}/g, '<secret>'],
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, '<secret>'],
  [/\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, 'Bearer <secret>'],
  [/\b((?:password|passwd|pwd|secret|token|api[_-]?key|credential)s?\s*[:=]\s*)\S+/gi, '$1<secret>'],
  [/\b([a-z][a-z0-9+.-]*:\/\/)[^\s/@]+@/gi, '$1<secret>@'],
];
const PATHS = [
  [/(?<![A-Za-z0-9])[A-Za-z]:[\\/][^\s'"`<>|]*/g, '<path>'],
  [/\\\\[^\s\\'"`]+\\[^\s'"`]*/g, '<path>'],
  [/(?<![\w.:/~-])\/[\w.@-]+\/[^\s'"`]*/g, '<path>'],
  [/~\/[^\s'"`]*/g, '<path>'],
];
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g;

// Every line of text, with secrets, absolute paths and e-mail addresses replaced.
export function scrub(text) {
  let out = String(text ?? '');
  for (const [re, to] of [...SECRETS, ...PATHS]) out = out.replace(re, to);
  return out.replace(EMAIL, '<email>');
}

// The first line of scrubbed text, one line with single spaces and at most max characters: the form evidence takes.
export function oneLine(text, max = 200) {
  const first = scrub(text).split(/\r?\n/)[0].replace(/\s+/g, ' ').trim();
  return first.length > max ? `${first.slice(0, max - 3)}...` : first;
}
