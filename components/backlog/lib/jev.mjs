// Jev decisions: launcher calls, adjudication requests packed under the limit and merged back, acceptance
// requests, and answer conversion. Jev reads only what a request carries; nothing here reads or writes the service key.
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { DETACHED, endTree, runTimed } from './process-tree.mjs';

export const ALIAS = 'jev-latest';
// An estimate, not a token count. Jev documents a limit of 32,000 tokens for the shared state plus the longest
// question. This value assumes three characters per token, which is not measured here. The whole request is
// measured, which leaves some margin over that state and question, but that is not a token guarantee: dense or
// non-English text can take more than three characters per token, so a request inside this limit can still be refused.
export const MAX_REQUEST_CHARS = 96_000;
export const MAX_FILE_CHARS = 20_000;
export const TIMEOUT_MS = 120_000;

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
// `started` is false only when no process was spawned, so a missing launcher is not a call.
export function callJev(route, requestFile, env = process.env, { timeout = timeoutFrom(env), cwd } = {}) {
  const file = launcher(env);
  if (!fs.existsSync(file)) return { ok: false, started: false, cause: `Jev launcher not found at ${file}` };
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
  if (!fs.existsSync(file)) return Promise.resolve({ ok: false, started: false, cause: `Jev launcher not found at ${file}` });
  return new Promise((resolve) => {
    const c = spawn(process.execPath, [file, route, path.resolve(requestFile), '--live'], { cwd, env, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true, detached: DETACHED });
    const out = [];
    let size = 0;
    let settled = false;
    const settle = (res) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      track(null);
      resolve({ ...answerOf(res, timeout), started: true });
    };
    const timer = setTimeout(() => { c.stdout.destroy(); endTree(c, { graceMs: 0 }); settle({ error: { code: 'ETIMEDOUT' } }); }, timeout);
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
