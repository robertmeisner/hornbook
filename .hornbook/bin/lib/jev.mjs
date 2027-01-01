// Jev decisions: launcher calls, adjudication requests packed under the limit and merged back, acceptance
// requests, and answer conversion. Jev reads only what a request carries; nothing here reads or writes the service key.
import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { FOLDER_FLAGS, folderPattern, homeFolders, knownFolders, spaced } from './known-folders.mjs';
import { DETACHED, endTree, runTimed, scriptEnv, whenReady } from './process-tree.mjs';
import { spawnGit } from './ledger.mjs';
import { statePath } from './names.mjs';

export const JEV_MODEL = 'jev-1.16.0';
// An estimate, not a token count. Jev documents a limit of 32,000 tokens for the shared state plus the longest
// question. This value assumes three characters per token, which is not measured here. The whole request is
// measured, which leaves some margin over that state and question, but that is not a token guarantee: dense or
// non-English text can take more than three characters per token, so a request inside this limit can still be refused.
export const MAX_REQUEST_CHARS = 96_000;
// A file passage sent for a code finding is at most this long (DH-104).
export const MAX_PASSAGE_CHARS = 6_000;
// An acceptance criterion's evidence is at most this long; the first item of each kind that matches is reserved first.
export const MAX_CRITERION_CHARS = 4_000;
export const RESERVED_ITEM_CHARS = 1_000;
export const MAX_HUNK_CHARS = 3_000;
// With less room than this left, a further evidence item is dropped instead of truncated.
export const MIN_ITEM_CHARS = 200;
// Function words only: content words such as test, task, code and npm stay, so "npm test passes" still matches a verify check.
export const STOPWORDS = new Set(['a', 'an', 'and', 'are', 'as', 'at', 'be', 'been', 'but', 'by', 'can', 'do', 'does', 'for', 'from', 'has', 'have', 'if', 'in', 'into', 'is', 'it', 'its', 'may', 'more', 'must', 'no', 'not', 'of', 'on', 'one', 'only', 'or', 'other', 'over', 'per', 'same', 'so', 'some', 'than', 'that', 'the', 'their', 'them', 'then', 'there', 'these', 'this', 'to', 'two', 'under', 'use', 'used', 'was', 'were', 'when', 'where', 'which', 'who', 'will', 'with', 'without']);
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
    cwd, env: scriptEnv(env), encoding: 'utf8', timeout, maxBuffer: 1 << 28, windowsHide: true,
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
    const c = spawn(process.execPath, [file, route, path.resolve(requestFile), '--live'], { cwd, env: scriptEnv(env), stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true, detached: DETACHED });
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
  const model = response?.model;
  if (model !== JEV_MODEL) {
    const safe = typeof model === 'string' && /^jev-(?:latest|\d{1,6}\.\d{1,6}\.\d{1,6})$/.test(model);
    const reported = safe ? model : model == null || model === '' ? 'missing' : 'invalid';
    return { ok: false, model: safe ? model : null, modelMismatch: true, cause: `Jev model mismatch: expected ${JEV_MODEL}, reported ${reported}` };
  }
  if (!response?.decisions || typeof response.decisions !== 'object') return { ok: false, cause: 'Jev answered without decisions' };
  return { ok: true, model: response.model, decisions: response.decisions, response };
}

// The passages of the files code findings name, each read at its finding's head. findings: [{ head, text }]. Returns, per
// finding, its citations in repository order; a file that several findings at one head name is one passage, shared. A path
// counts as a whole token, optionally followed by :<line>. Binary files are skipped. A file up to MAX_PASSAGE_CHARS is
// sent whole; a longer one as MAX_PASSAGE_CHARS characters from the first line any of those findings names
// (`<path>:<n>` or `lines <n>-<m>`), else from its head, and startLine is the passage's first line.
export function codePassages(repo, findings) {
  const trees = new Map();
  const tree = (head) => {
    if (!trees.has(head)) {
      const listing = spawnGit(['ls-tree', '-r', '--name-only', head], { cwd: repo, encoding: 'utf8', maxBuffer: 1 << 28, windowsHide: true }, { allowFail: true });
      trees.set(head, listing.status === 0 ? listing.stdout.split('\n').map((l) => l.trim()).filter(Boolean) : []);
    }
    return trees.get(head);
  };
  const groups = new Map();
  findings.forEach((f, i) => {
    if (!f.head) return;
    for (const p of tree(f.head)) {
      if (!namesPath(f.text, p)) continue;
      const g = groups.get(`${f.head}:${p}`) ?? groups.set(`${f.head}:${p}`, { head: f.head, path: p, texts: [], at: [] }).get(`${f.head}:${p}`);
      g.texts.push(f.text);
      g.at.push(i);
    }
  });
  const out = findings.map(() => []);
  for (const g of groups.values()) {
    const blob = spawnGit(['show', `${g.head}:${g.path}`], { cwd: repo, maxBuffer: 1 << 28, windowsHide: true }, { allowFail: true });
    if (blob.status !== 0 || blob.stdout.includes(0)) continue;
    const whole = blob.stdout.toString('utf8');
    let startLine = 1;
    let text = whole;
    if (whole.length > MAX_PASSAGE_CHARS) {
      const first = firstNamedLine(g.texts, g.path);
      const lines = whole.split('\n');
      if (first > 1 && first <= lines.length) { startLine = first; text = lines.slice(first - 1).join('\n'); }
      text = text.slice(0, MAX_PASSAGE_CHARS);
    }
    const cite = { ref: `${g.head}:${g.path}`, kind: 'file', description: `the file ${g.path} at commit ${g.head}`, text, startLine };
    for (const i of g.at) out[i].push(cite);
  }
  return out;
}

// The smallest line a text names for the path, as <path>:<n> or "lines <n>-<m>"; 0 when none.
function firstNamedLine(texts, p) {
  const named = [];
  for (const t of texts) {
    for (const m of t.matchAll(new RegExp(`${escapeRe(p)}:(\\d+)`, 'g'))) named.push(Number(m[1]));
    for (const m of t.matchAll(/\blines (\d+)-\d+/g)) named.push(Number(m[1]));
  }
  return named.length ? Math.min(...named) : 0;
}

const escapeRe = (p) => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const namesPath = (text, p) => new RegExp(`(^|[^\\w./-])${escapeRe(p)}(?![\\w./-])`).test(text);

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
  let res;
  // A refused start that stays refused is a cause too, never a head that is not available (DH-17).
  try { res = spawnGit(['rev-parse', '--verify', '--quiet', `${h}^{commit}`], { cwd: repo, encoding: 'utf8', windowsHide: true }, { allowFail: true }); } catch (e) { return { ok: false, cause: e.message }; }
  const commit = res.status === 0 ? res.stdout.trim() : '';
  return commit ? { ok: true, commit } : { ok: false, cause: `reviewed head ${h} is not available` };
}

// Whether path is in the tree of commit. An empty listing is absence; a Git failure is a cause, so it is never
// mistaken for absence, and neither is a refused start (DH-17).
export function absentAt(repo, commit, file) {
  let res;
  try { res = spawnGit(['ls-tree', '-z', '--full-tree', commit, '--', file], { cwd: repo, encoding: 'utf8', maxBuffer: 1 << 28, windowsHide: true }, { allowFail: true }); } catch (e) { return { ok: false, cause: e.message }; }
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

// The citation of a finding's source receipt, as the adjudication builders hand it over.
export const receiptCite = (ref, text) => ({ ref, kind: 'receipt', description: "the finding's source receipt", text });

// findings: [{ index, receipt, finding, severity, text, cites: [{ ref, kind, description, text, startLine? }] }]; cites[0] is
// the task and the finding's own receipt is its first kind 'receipt' cite. index is the finding's position in the whole run,
// so its questions d<i> and c<i>_<k> (k the position in cites) keep their ids in every request and answers merge by id.
// Each text is sent once: the task in task, every other cited text in evidence, however many findings cite it.
export function adjudicationRequest({ task, findings }) {
  const describe = (c) => (c.ref === task.ref ? 'the task file' : c.description);
  const evidence = new Map();
  for (const f of findings) {
    for (const c of f.cites) {
      if (c.ref === task.ref || evidence.has(c.ref)) continue;
      evidence.set(c.ref, { ref: c.ref, kind: c.kind, description: c.description, text: c.text, ...(c.startLine && { startLine: c.startLine }) });
    }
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
    f.cites.forEach((c, k) => {
      questions[`c${f.index}_${k}`] = {
        type: 'noul',
        instructions: `Does ${describe(c)} (${c.ref}) settle finding ${key}, so that it is evidence for the disposition? true means it does, false means it does not.`,
      };
    });
  }
  return { request: { model: JEV_MODEL, state, questions } };
}

// criterion evidence ------------------------------------------------------------------------------------------------

const TRUNCATED = '… (truncated)';
// The text, or its first max - marker characters and the marker, so the result is at most max characters.
const cut = (text, max) => (text.length <= max ? text : `${text.slice(0, Math.max(0, max - TRUNCATED.length))}${TRUNCATED}`);
const wordsOf = (text) => String(text ?? '').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
// The criterion's search terms: whole words of four or more characters that are not function words.
export const termsOf = (text) => [...new Set(wordsOf(text).filter((w) => w.length >= 4 && !STOPWORDS.has(w)))];
const hasTerm = (terms, ...texts) => { const words = new Set(wordsOf(texts.join(' '))); return terms.some((t) => words.has(t)); };

// The tests, checks and findings a verified head can show for acceptance, read once for all criteria of a task.
// verify: { ref, receipt }; reviews: [{ ref, type, receipt }]; the receipts are as the ledger holds them.
// Returns { checks, findings, tests, paths, hunk(path) } where each item is { ref, kind, description, text } plus the words
// it matches on (match). Tests are read from test/**/*.test.mjs at the verified head: range.head, else reviewedHead, else integrated.
export function acceptanceSources({ repo, verify, reviews = [] }) {
  const v = verify.receipt;
  const checks = (v.checks ?? []).map((c, i) => ({
    ref: `${verify.ref}#check-${i}`, kind: 'check', description: `check ${c.name} in the verify receipt`, text: `${c.result ?? ''}: ${c.source ?? ''}`, match: `${c.name} ${c.source}`,
  }));
  const findings = reviews.flatMap((r) => (r.receipt.findings ?? []).map((f) => ({
    ref: `${r.ref}#${f.id}`, kind: 'finding', description: `finding ${f.id} in the ${r.type} receipt`,
    text: `${f.text}\n${r.type === 'review' ? `verdict ${r.receipt.verdict}` : `subject ${r.receipt.subject}`}`, match: String(f.text ?? ''),
  })));
  const head = v.range?.head ?? v.reviewedHead ?? v.integrated;
  const git = (...args) => spawnGit(args, { cwd: repo, encoding: 'utf8', maxBuffer: 1 << 28, windowsHide: true }, { allowFail: true });
  const lastTest = checks.findLast((c) => c.match.toLowerCase().includes('test'));
  const result = lastTest ? lastTest.text.split(': ')[0] : 'not recorded';
  const tests = [];
  let paths = [];
  if (head) {
    const grep = git('grep', '-n', '-I', '-E', '(test|it|describe)\\(', head, '--', 'test/*.test.mjs');
    for (const line of grep.status === 0 ? grep.stdout.split('\n') : []) {
      const m = line.slice(head.length + 1).match(/^(.+?):(\d+):(.*)$/);
      const title = m?.[3].match(/\b(?:test|it|describe)\(\s*(['"`])((?:\\.|(?!\1).)*)\1/)?.[2];
      if (title) tests.push({ ref: `${head}:${m[1]}:${m[2]}`, kind: 'test', description: `test ${title}`, text: `${title} — ${result}`, match: title });
    }
    const listing = git('ls-tree', '-r', '--name-only', head);
    paths = listing.status === 0 ? listing.stdout.split('\n').map((l) => l.trim()).filter(Boolean) : [];
  }
  const hunk = (p) => {
    if (!v.range?.base || !v.range?.head) return null;
    const diff = git('diff', v.range.base, v.range.head, '--', p);
    const at = diff.status === 0 ? diff.stdout.indexOf('\n@@') : -1;
    return at < 0 ? null : { ref: `${head}:${p}`, kind: 'diff', description: `diff of ${p}`, text: cut(diff.stdout.slice(at + 1), MAX_HUNK_CHARS) };
  };
  return { checks, findings, tests, paths, hunk };
}

// The evidence one criterion gets, in source order (checks, findings, tests, hunks), at most MAX_CRITERION_CHARS characters of
// text. The first item of each kind that matches is reserved first, at most RESERVED_ITEM_CHARS characters; the other
// items then fill the room left in order, each cut to fit and dropped when under MIN_ITEM_CHARS would remain.
export function criterionEvidence(text, sources) {
  const terms = termsOf(text);
  const hunks = (sources.paths ?? []).filter((p) => namesPath(text, p)).map((p) => sources.hunk(p)).filter(Boolean);
  const kinds = [
    (sources.checks ?? []).filter((c) => hasTerm(terms, c.match)),
    (sources.findings ?? []).filter((f) => hasTerm(terms, f.match)),
    (sources.tests ?? []).filter((t) => hasTerm(terms, t.match)),
    hunks,
  ].filter((items) => items.length);
  const first = kinds.map(([item]) => ({ ...item, text: cut(item.text, RESERVED_ITEM_CHARS) }));
  let room = MAX_CRITERION_CHARS - first.reduce((n, i) => n + i.text.length, 0);
  return kinds.flatMap((items, k) => [first[k], ...items.slice(1).flatMap((item) => {
    if (room < MIN_ITEM_CHARS) return [];
    const kept = { ...item, text: cut(item.text, room) };
    room -= kept.text.length;
    return [kept];
  })]);
}

// criteria: [{ text }]; verify: { ref }; sources as acceptanceSources builds them; images: [{ ref, format, data_base64 }].
// The state carries the task and summary once and a deduplicated evidence list; a criterion lists the refs of its items.
// Images are assets through decide-images, and each asset id is named in the state.
export function acceptanceRequest({ goal, task, summary = '', criteria, verify, sources, images = [] }) {
  const assets = {};
  const imageState = images.map((img, k) => {
    const id = `image-${k + 1}`;
    assets[id] = { type: 'image', format: img.format, data_base64: img.data_base64 };
    return { ref: img.ref, asset: id };
  });
  const per = criteria.map((c) => criterionEvidence(c.text, sources));
  // One list entry per ref: an item shared by criteria keeps its shortest text, so no criterion exceeds its own cap.
  const evidence = new Map();
  for (const item of per.flat()) {
    const { match, ...sent } = item;
    if (!evidence.has(item.ref) || sent.text.length < evidence.get(item.ref).text.length) evidence.set(item.ref, sent);
  }
  const state = {
    goal,
    task: { ref: task.ref, text: task.text },
    ...(summary && { summary }),
    criteria: criteria.map((c, i) => ({ text: c.text, refs: per[i].map((e) => e.ref) })),
    evidence: [...evidence.values()],
    ...(imageState.length && { images: imageState }),
  };
  const questions = {};
  criteria.forEach((c, i) => {
    const labels = { [task.ref]: 'the task file', [verify.ref]: 'the verify receipt', ...Object.fromEntries(per[i].map((e) => [e.ref, e.description])), ...Object.fromEntries(images.map((img) => [img.ref, `the image ${img.ref}`])) };
    questions[`m${i}`] = {
      type: 'noul',
      instructions: `Is acceptance criterion #${i + 1} met by the task, the summary and the evidence listed for it in state? true means it is met, false means it is not.`,
    };
    questions[`c${i}`] = {
      type: 'choice',
      instructions: `Choose the single reference that best shows whether acceptance criterion #${i + 1} is met. Choose only one of the candidate labels.`,
      criteria: labels,
    };
  });
  const request = { model: JEV_MODEL, state, questions, ...(imageState.length && { assets }) };
  return { request, route: imageState.length ? 'decide-images' : 'decide' };
}

// The cited references of finding f at position i: every candidate answered true, in candidate order.
const trueCites = (f, i, decisions) => f.cites.filter((_, k) => decisions[`c${i}_${k}`]?.value === true).map((c) => c.ref);
const ownReceipt = (f) => f.cites.find((c) => c.kind === 'receipt')?.ref;

// The agent's proposal shape, built only from Jev's answers. The reason is deterministic: Jev returns no prose. With no
// candidate confirmed, a selected disposition cites the finding's own receipt.
export function toProposalOutput(findings, decisions, { model }) {
  return {
    findings: findings.map((f, i) => {
      const d = decisions[`d${i}`] ?? {};
      const cited = trueCites(f, i, decisions);
      return {
        receipt: f.receipt,
        finding: f.finding,
        disposition: d.value,
        reason: `Jev ${model} answered ${d.value} over the handed evidence (p=${d.probability}, margin=${d.margin})`,
        evidence: cited.length ? cited : d.status === 'selected' ? [ownReceipt(f)] : [],
      };
    }),
  };
}

// Only a disposition that is not selected needs the agent; a citation answer never does.
export const needsReview = (decisions, indices) => indices.map((i) => `d${i}`).filter((id) => decisions[id]?.status !== 'selected');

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
  for (const [k, group] of packed.groups.entries()) {
    const suffix = k === 0 ? '' : `-${k + 1}`;
    const indices = group.map((f) => f.index);
    const requestFile = path.join(dir, `request${suffix}.json`);
    const { request } = adjudicationRequest({ task, findings: group });
    fs.writeFileSync(requestFile, JSON.stringify(request));
    const res = yield requestFile;
    if (res.started) progress.requests += 1;
    if (!res.ok) return { ok: false, cause: res.cause };
    fs.writeFileSync(path.join(dir, `response${suffix}.json`), `${JSON.stringify(res.response, null, 2)}\n`);
    const open = needsReview(res.decisions, indices);
    if (open.length && stopOnReview) return { ok: false, cause: `Jev needs review on ${open.join(', ')}` };
    for (const id of Object.keys(request.questions)) decisions[id] = res.decisions[id];
  }
  return { ok: true, model: JEV_MODEL, decisions };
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
    const cited = trueCites(f, i, decisions);
    return { receipt: f.receipt, finding: f.finding, disposition: d.value, status: d.status, probability: d.probability, margin: d.margin, references: cited.length ? cited : [ownReceipt(f)] };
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
  return { request: { model: JEV_MODEL, state, questions } };
}

// { verdict: harness|task, task: <id>|null, status, probability }; task is null when the question was not asked or none won.
// With the request's questions, null unless every asked question has a selected answer among its own choices,
// so a missing, unsettled or unknown answer never counts as a judgement.
// One improvement cause is judged by two write-once files in the state folder's retrospective folder, so no writer replaces another's record.
// The lease, leasePath, is published before Jev is asked: { pending, pid, at, until }. It is in flight while its pid is alive
// and now is before until, the deadline its owner set from its own Jev timeout plus LEASE_MARGIN_MS. A reader's timeout never
// enters the test, so every reader judges the same lease. The outcome, judgementPath, is published once after the answer: { verdict, task } when
// Jev answered, or { fallback: true }. A lease that is not in flight is settled by a fallback outcome, so Jev is never asked
// twice for one cause. Whoever publishes the outcome first decides it; a later writer, even one that asked Jev, reads that
// outcome and changes nothing.
const judgementName = (cause) => `judgement-${createHash('sha256').update(cause).digest('hex').slice(0, 16)}`;
export const judgementPath = (project, cause) => statePath(project, 'retrospective', `${judgementName(cause)}.json`);
export const leasePath = (project, cause) => statePath(project, 'retrospective', `${judgementName(cause)}.lease.json`);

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
// ask(request) returns { verdict, task }, { fallback: true, cause } or null, and a throw counts as null. now is epoch milliseconds; timeoutMs is the Jev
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
  if (answer?.fallback) return settle({ fallback: true, cause: answer.cause });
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
const KEY = '(?:password|passwd|pwd|secret|token|api[_-]?key|credential)s?';
// The value of a key ends where the next key with a value begins: `token: ` can stand at the end of a value without a space.
// Stop before the query separator so a following variable keeps its name on the next pass.
const NEXT_KEY = `\uffff?(?:[&?](?:[a-z0-9_]+_)?|\\b|(?<=_))` + KEY + '\\s*[:=]\\s*\\S';
const NO_SECRET = /^["']?(?:none|no|\*{3,}|\[REDACTED\])["'`.,;:!?)\]}]*$/i;
const COUNT = /^["']?\d+(?:[.,_]\d+)*[kmb%]?["'`.,;:!?)\]}]*$/i;
const METRIC = /^["']?-?\d+(?:\.\d+)?(?:e[+-]?\d+)?["'`,;]?$/i;
const withoutValue = (all, key, value, at, text) => {
  const json = key.includes('"'), variable = text[at - 1] === '_';
  if (NO_SECRET.test(value)) return all;
  if (/^(?:tokens|secrets)\b/i.test(key) && COUNT.test(value) && value.replace(/\D/g, '').length <= 12) return all;
  if (variable) {
    if (/^["']?[$<?]/.test(value) || /^(?:""|''|["'`]|true|false|yes|null)$/i.test(value)) return all;
    if (/^token\b/i.test(key) && /(?:^|[^a-z0-9])(?:per|first)_$/i.test(text.slice(Math.max(0, at - 7), at)) && METRIC.test(value)) return all;
  }
  if (json && /^(?:""|null|true|false|<path>)$/.test(value)) return all;
  return key + (json && value.startsWith('"') ? '"<secret>"' : '<secret>');
};
const SECRETS = [
  [/\b(?:sk|pk|rk)[-_][A-Za-z0-9_-]{12,}/g, '<secret>'],
  [/\b(?:gh[pousr]_|github_pat_)[A-Za-z0-9_]{16,}/g, '<secret>'],
  [/\bAKIA[0-9A-Z]{16}\b/g, '<secret>'],
  [/\bxox[abprs]-[A-Za-z0-9-]{10,}/g, '<secret>'],
  [/\bAIza[0-9A-Za-z_-]{30,}/g, '<secret>'],
  // The parts behind the first are optional, so a very long word that is no token is passed over whole (DH-3160).
  [/\beyJ[A-Za-z0-9_-]{8,}(\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,})?/g, (word, rest) => (rest ? '<secret>' : word)],
  [/\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, 'Bearer <secret>'],
  // A key is a word of its own or ends a variable's name, as in GITHUB_TOKEN. Quoted, as in JSON, its value goes up to the closing
  // quote; a list and an object behind it stay.
  [new RegExp('((?<![A-Za-z0-9_])' + KEY + '\\s*[:=]\\s*|(?<=_)' + KEY + '[ \\t]*(?::|=(?!=))[ \\t]*)' +
    '((?=' + NEXT_KEY + ')|(?:(?!' + NEXT_KEY + ')\\S)+)', 'gi'), withoutValue],
  // An unquoted path after a quoted key can contain commas or brackets. Read it before splitting JSON values.
  [new RegExp('(?<![A-Za-z0-9])(' + KEY + '"\\s*:\\s*)(?:[a-z]:[\\\\/]|\\\\\\\\|~?/)[^\\s"\\x27\\x60]*', 'gi'), '$1<path>'],
  [new RegExp(`(?<![A-Za-z0-9])(${KEY}"\\s*:\\s*)("[^"\\\\\\n]*(?:\\\\.[^"\\\\\\n]*)*"?|[^\\s",[\\]{}]+)`, 'gi'), withoutValue],
  // Read back from the ://, as a very long word would else be read again from each of its parts (DH-3155).
  [/(?<=\b[a-z][a-z0-9+.-]*:\/\/)[^\s/@]+@/gi, '<secret>@'],
];
const PATHS = [
  [/(?<![A-Za-z0-9])[A-Za-z]:[\\/][^\s'"`<>|]*/g, '<path>'],
  [/\\\\[^\s\\'"`]+\\[^\s'"`]*/g, '<path>'],
  // A home folder or a mounted drive, also behind an alias, a variable, a bracket, a colon, file:// or a written-out \n.
  [/(?:(?<![\w.~-]|:\/)|(?<=\\[nrt]))\/(?:[A-Za-z]\/Users|home|Users|root|mnt|media|Volumes)\/[^\s'"`]+/g, '<path>'],
  // Any other path from a root, except the null device, a bin program, an /api route, a one-word regular expression and a
  // placeholder as the second part; behind @ } ) ] a relative path goes on.
  [/(?<![\w.:/~@})\]-])\/(?!dev\/null\b|(?:usr\/(?:local\/)?)?bin\/|api\/|[\w-]+\/(?:[dgimsuvy]*(?:[\s'"`),;\]}]|\.[a-z]+\(|$)|[:{$<]))[\w.@-]+\/[^\s'"`]*/g, '<path>'],
  [/~\/[^\s'"`]*/g, '<path>'],
];
// The part behind the name is optional, so a very long word that is no address is passed over whole (DH-3155).
const EMAIL = /[A-Za-z0-9._%+-]+(@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,})?/g;

// In the name of a folder hb knows, U+FFFF stands for each space and quote while the rules above run: they hide what they hid,
// and do not stop inside the name. It also stands before a last word that is a key itself, whose value they hide.
const LAST_KEY = new RegExp(`\\b(?:${KEY}|Bearer)$`, 'i');
const masked = (folder) => folder.replace(/[\s'"`]/g, '\uffff').replace(LAST_KEY, '\uffff$&');

// A folder on a Windows drive in each of its spellings, C:\Users, /c/Users and /mnt/c/Users, as a text can come from a shell or
// a WSL window that writes it another way than this one.
function spellings(folder) {
  const [, windows, mounted, rest] = folder.match(/^(?:([a-z]):|(?:\/mnt)?\/([a-z]))([\\/].*)$/i) ?? [], drive = windows ?? mounted;
  return drive ? [drive.toLowerCase(), drive.toUpperCase()].flatMap((l) => [`${l}:${rest}`, `/${l}${rest}`, `/mnt/${l}${rest}`]) : [folder];
}

// Finds the folders hb knows that have a space, and the home folder also without one where its slashes are written \/ or where it
// stands directly behind a dash or an underscore; `left` finds what the rules leave of them. The folders are read at each call,
// and the patterns are made again only when they changed: a check of the documents cleans each line many times.
let made = {};
function patterns() {
  const folders = knownFolders().filter(spaced).flatMap(spellings), homes = homeFolders().filter((folder) => folder.split(/[\\/]+/).length > 2).flatMap(spellings);
  const key = [...folders, '', ...homes].join('\n');
  if (made.key !== key) {
    const found = (as) => `${folderPattern(folders.map(as))}|${folderPattern(homes.map(as), '\\\\{1,2}/')}|(?<=[-_])${folderPattern(homes.map(as))}`;
    made = { key, known: new RegExp(found((folder) => folder), FOLDER_FLAGS), left: new RegExp(`(?:${found(masked)}|\uffff)[^\\s'"\`]*`, FOLDER_FLAGS) };
  }
  return made;
}

// Every line of text, with secrets, absolute paths and e-mail addresses replaced.
export function scrub(text) {
  const { known, left } = patterns();
  let out = String(text ?? '').replace(known, masked);
  for (const [re, to] of [...SECRETS, ...PATHS]) out = out.replace(re, to);
  return out.replace(left, '<path>').replace(EMAIL, (word, domain) => (domain ? '<email>' : word));
}

// The first line of scrubbed text, one line with single spaces and at most max characters: the form evidence takes.
export function oneLine(text, max = 200) {
  const first = scrub(text).split(/\r?\n/)[0].replace(/\s+/g, ' ').trim();
  return first.length > max ? `${first.slice(0, max - 3)}...` : first;
}
