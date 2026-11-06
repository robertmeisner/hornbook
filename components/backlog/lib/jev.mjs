// Jev decisions: one launcher call, request builders for adjudication and acceptance, and answer conversion.
// Jev reads only what a request carries; nothing here reads or writes the service key.
import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const ALIAS = 'jev-latest';
export const MAX_REQUEST_CHARS = 200_000;
export const MAX_FILE_CHARS = 20_000;
export const TIMEOUT_MS = 120_000;
// A lease records its owner's own deadline: the owner's Jev timeout plus this margin for the work around the call.
export const LEASE_MARGIN_MS = 60_000;

const DISPOSITIONS = {
  accepted: 'the finding is right and needs a repair, which an independent recheck will confirm later',
  rejected: 'the finding is wrong or does not apply, and the reason says why',
  deferred: 'the finding cannot be settled now; a deferred finding keeps blocking the next gate',
};

// The launcher is a machine-local program holding the key; the harness never reads or copies it.
export function launcher(env = process.env) {
  const own = env.HB_JEV_LAUNCHER;
  if (own) return own;
  return path.join(env.LOCALAPPDATA ?? '', 'Jev', 'bin', 'jev.mjs');
}

// HB_JEV_TIMEOUT_MS shortens the wait for tests and for a machine whose launcher hangs.
export function timeoutFrom(env = process.env) {
  const raw = env.HB_JEV_TIMEOUT_MS;
  if (raw === undefined || raw === '') return TIMEOUT_MS;
  if (!/^[1-9]\d*$/.test(raw)) throw new Error(`HB_JEV_TIMEOUT_MS must be a positive whole number of milliseconds, not "${raw}"`);
  return Number(raw);
}

// Calls `node <launcher> decide|decide-images <absolute request> --live`. Exit 2 is an answer whose
// decisions need review; exit 1, no JSON, a timeout or a spawn failure is a cause the caller falls back on.
export function callJev(route, requestFile, env = process.env, { timeout = timeoutFrom(env), cwd } = {}) {
  const file = launcher(env);
  if (!fs.existsSync(file)) return { ok: false, cause: `Jev launcher not found at ${file}` };
  const res = spawnSync(process.execPath, [file, route, path.resolve(requestFile), '--live'], {
    cwd, env, encoding: 'utf8', timeout, maxBuffer: 1 << 28, windowsHide: true,
  });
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
  const listing = spawnSync('git', ['ls-tree', '-r', '--name-only', head], { cwd: repo, encoding: 'utf8', maxBuffer: 1 << 28 });
  if (listing.status !== 0) return [];
  const files = [];
  for (const p of listing.stdout.split('\n').map((l) => l.trim()).filter(Boolean)) {
    if (!namesPath(text, p)) continue;
    const blob = spawnSync('git', ['show', `${head}:${p}`], { cwd: repo, maxBuffer: 1 << 28 });
    if (blob.status !== 0 || blob.stdout.includes(0)) continue;
    const whole = blob.stdout.toString('utf8');
    files.push({ path: p, text: whole.length > MAX_FILE_CHARS ? `${whole.slice(0, MAX_FILE_CHARS)}\n… (truncated)` : whole });
  }
  return files;
}

const namesPath = (text, p) => new RegExp(`(^|[^\\w./-])${p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w./-])`).test(text);

// The size that counts toward MAX_REQUEST_CHARS, without image data.
export function requestSize(request) {
  const assets = request.assets ? Object.fromEntries(Object.keys(request.assets).map((k) => [k, {}])) : undefined;
  return JSON.stringify({ ...request, ...(assets && { assets }) }).length;
}

// findings: [{ receipt, finding, severity, text, source: { ref, text }, candidates: [{ ref, text }] }].
// The state carries every text Jev may cite, and each choice cites one of its own finding's candidates.
export function adjudicationRequest({ goal, task, findings }) {
  const state = {
    goal,
    task: { ref: task.ref, text: task.text },
    findings: findings.map((f) => ({
      receipt: f.receipt,
      finding: f.finding,
      severity: f.severity,
      text: f.text,
      source: { ref: f.source.ref, text: f.source.text },
      candidates: f.candidates.map((c) => ({ ref: c.ref, text: c.text })),
    })),
  };
  const questions = {};
  findings.forEach((f, i) => {
    const key = `${f.receipt}#${f.finding}`;
    questions[`d${i}`] = {
      type: 'choice',
      instructions: `Decide finding ${key}. Choose exactly one disposition: ${Object.entries(DISPOSITIONS).map(([k, v]) => `${k} means ${v}`).join('; ')}.`,
      criteria: { ...DISPOSITIONS },
    };
    questions[`c${i}`] = {
      type: 'choice',
      instructions: `Choose the single reference that best settles finding ${key}. Choose only one of the candidate labels; it is cited as the finding's evidence.`,
      criteria: Object.fromEntries(f.candidates.map((c) => [c.ref, c.ref])),
    };
  });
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

export const allSelected = (decisions, count) => Array.from({ length: count }, (_, i) => [`d${i}`, `c${i}`])
  .flat().every((id) => decisions[id]?.status === 'selected');

export const needsReview = (decisions, count) => Array.from({ length: count }, (_, i) => [`d${i}`, `c${i}`])
  .flat().filter((id) => decisions[id]?.status !== 'selected');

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
