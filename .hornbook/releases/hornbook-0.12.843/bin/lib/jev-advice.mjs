// Jev advice for builds and reviews (DH-2314): a yes-or-no question per acceptance criterion, or one about a review
// finding, asked through the launcher a gate already uses. The answer is printed for the agent that asked and recorded
// under jev-advice/ in the run's artifacts; it is advice only, and no gate, verdict, receipt or disposition reads it.
import fs from 'node:fs';
import path from 'node:path';
import { JEV_MODEL, MAX_CRITERION_CHARS, MAX_REQUEST_CHARS, MIN_ITEM_CHARS, callJevAsync, codePassages, launcher, requestSize, scrub } from './jev.mjs';
import { spawnGit } from './ledger.mjs';

const DIR = 'jev-advice';
const TRUNCATED = '… (truncated)';
const cut = (text, max) => (text.length <= max ? text : `${text.slice(0, Math.max(0, max - TRUNCATED.length))}${TRUNCATED}`);

// Marks a run whose builder may ask for advice: written only when the launcher launcher() resolves exists, so a prompt
// offers the request only where a call can start. A ready.json left from an earlier start is removed when it cannot.
export function ready(artifacts, env = process.env) {
  const file = launcher(env);
  const target = path.join(artifacts, DIR, 'ready.json');
  if (!file || !fs.existsSync(file)) { fs.rmSync(target, { force: true }); return false; }
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, `${JSON.stringify({ ready: true })}\n`);
  return true;
}

// The numbered acceptance criteria of message.md, with their continuation lines, as the gate reads them.
function criteriaOf(message) {
  const section = message.match(/^Acceptance criteria:\n([\s\S]*?)(?=\n\nDefinition of done:\n)/m);
  if (!section) throw new Error('message.md holds no acceptance criteria');
  const criteria = [];
  for (const line of section[1].split('\n')) {
    const m = line.match(/^(\d+)\. (\S.*)$/);
    if (m) criteria.push({ number: Number(m[1]), text: m[2] });
    else if (criteria.length) criteria.at(-1).text += `\n${line}`;
  }
  if (!criteria.length) throw new Error('message.md holds no numbered acceptance criteria');
  return criteria;
}

function git(repo, args) {
  const res = spawnGit(args, { cwd: repo, encoding: 'utf8', maxBuffer: 1 << 28, windowsHide: true }, { allowFail: true });
  if (res.status !== 0) throw new Error(`git ${args[0]} failed: ${(res.stderr ?? '').trim() || res.error?.message || `exit ${res.status}`}`);
  return res.stdout;
}

const readJson = (file) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } };

// The latest check results: the newest post-fix round's, else the verify step's. One line per check, without its log.
function checkLines(artifacts) {
  let rounds = [];
  try { rounds = fs.readdirSync(path.join(artifacts, 'post-fix')).filter((f) => /^\d+$/.test(f)).map(Number).sort((a, b) => b - a); } catch { /* no fix round */ }
  for (const file of [...rounds.map((n) => path.join(artifacts, 'post-fix', String(n), 'checks.json')), path.join(artifacts, 'checks.json')]) {
    const checks = readJson(file);
    if (Array.isArray(checks)) return checks.map((c) => `${c.name}: exit ${c.exitCode ?? 'none'}${c.head ? ` at ${String(c.head).slice(0, 12)}` : ''}: ${c.command ?? ''}`.trim()).join('\n');
  }
  return null;
}

function criteriaRequest(artifacts, repo) {
  const message = fs.readFileSync(path.join(artifacts, 'message.md'), 'utf8');
  const criteria = criteriaOf(message);
  const baseline = message.match(/^Claim baseline: ([0-9a-f]{40})$/m)?.[1] ?? readJson(path.join(artifacts, 'provenance.json'))?.claimBaseline;
  if (!baseline) throw new Error('no claim baseline in message.md or provenance.json');
  const checks = checkLines(artifacts);
  const evidence = [
    ...(checks ? [{ ref: 'checks', kind: 'checks', description: 'the latest check results', text: scrub(checks) }] : []),
    { ref: `${baseline.slice(0, 12)}..HEAD`, kind: 'diff', description: 'the change since the claim baseline', text: scrub(git(repo, ['diff', baseline, 'HEAD'])) },
  ];
  const state = {
    goal: 'Say, for each acceptance criterion, whether the change at HEAD meets it on this evidence.',
    criteria: criteria.map((c) => ({ id: c.number, text: cut(scrub(c.text), MAX_CRITERION_CHARS) })),
    evidence,
  };
  const questions = Object.fromEntries(criteria.map((c) => [`c${c.number}`, {
    type: 'noul',
    instructions: `Does the change at HEAD meet acceptance criterion #${c.number}, on the evidence given? true means it is met, false means it is not.`,
  }]));
  return { request: { model: JEV_MODEL, state, questions }, keys: criteria.map((c) => [`c${c.number}`, c.number]) };
}

function findingRequest(repo, file) {
  if (!file) throw new Error('name the file that holds the finding');
  const text = fs.readFileSync(file, 'utf8').trim();
  if (!text) throw new Error(`the finding file ${file} is empty`);
  const head = git(repo, ['rev-parse', 'HEAD']).trim();
  const [cites] = codePassages(repo, [{ head, text }]);
  const state = {
    goal: 'Say whether the change at HEAD has the defect this review finding describes.',
    finding: cut(scrub(text), MAX_CRITERION_CHARS),
    evidence: cites.map((c) => ({ ref: c.ref, kind: c.kind, description: c.description, text: scrub(c.text), ...(c.startLine > 1 && { startLine: c.startLine }) })),
  };
  const questions = { defect: { type: 'noul', instructions: 'Does the change at HEAD have the defect the finding describes? true means the defect is present, false means it is absent.' } };
  return { request: { model: JEV_MODEL, state, questions }, keys: [['defect', null]] };
}

// Shrinks the last evidence item by the excess, dropping it when that leaves less than MIN_ITEM_CHARS, until the request
// fits MAX_REQUEST_CHARS. Returns a cause when even without evidence it does not.
function fit(request) {
  const evidence = request.state.evidence;
  for (let over = requestSize(request) - MAX_REQUEST_CHARS; over > 0; over = requestSize(request) - MAX_REQUEST_CHARS) {
    const last = evidence.at(-1);
    if (!last) return `the request is ${over} characters over the ${MAX_REQUEST_CHARS}-character limit without evidence`;
    const room = last.text.length - over - TRUNCATED.length - 16;
    if (room < MIN_ITEM_CHARS) evidence.pop();
    else last.text = cut(last.text, room);
  }
  return null;
}

// The next numbered request folder, jev-advice/<n>; a folder another request made first is skipped.
function requestDir(artifacts) {
  const root = path.join(artifacts, DIR);
  fs.mkdirSync(root, { recursive: true });
  for (let n = fs.readdirSync(root).filter((f) => /^\d+$/.test(f)).length + 1; ; n += 1) {
    try { fs.mkdirSync(path.join(root, String(n))); return { n, dir: path.join(root, String(n)) }; } catch (e) { if (e.code !== 'EEXIST') throw e; }
  }
}

const word = (kind, d) => {
  if (d?.status !== 'selected' || typeof d.value !== 'boolean') return 'unsure';
  if (kind === 'finding') return d.value ? 'defect present' : 'defect absent';
  return d.value ? 'met' : 'not met';
};
const shown = (d) => `(${d?.status ?? 'no decision'}${typeof d?.probability === 'number' ? `, p=${d.probability}` : ''})`;

// gate.mjs jev-advice <artifacts> criteria|finding <file> --step <step>. Prints one line per question, or one line naming
// why there is no answer, and appends the request's record to jev-advice/requests.jsonl. Never throws for a Jev problem.
export async function advise(artifacts, args, { env = process.env, repo = process.cwd(), track } = {}) {
  const at = args.indexOf('--step');
  const step = at >= 0 ? args[at + 1] : undefined;
  const rest = at >= 0 ? [...args.slice(0, at), ...args.slice(at + 2)] : args;
  const [kind, file] = rest;
  if (!['criteria', 'finding'].includes(kind) || !step) {
    console.log('jev: not asked (usage: jev-advice <artifacts> criteria|finding <file> --step <step>)');
    return;
  }
  const record = { step, kind, called: false, questions: 0, answers: [], model: null };
  const finish = (line, cause) => {
    if (cause) record.cause = cause;
    fs.mkdirSync(path.join(artifacts, DIR), { recursive: true });
    fs.appendFileSync(path.join(artifacts, DIR, 'requests.jsonl'), `${JSON.stringify(record)}\n`);
    console.log(line);
  };
  let built;
  try {
    built = kind === 'criteria' ? criteriaRequest(artifacts, repo) : findingRequest(repo, path.resolve(file ?? ''));
    const over = fit(built.request);
    if (over) throw new Error(over);
  } catch (e) {
    finish(`jev: not asked (${e.message})`, e.message);
    return;
  }
  const { n, dir } = requestDir(artifacts);
  record.request = n;
  const requestFile = path.join(dir, 'request.json');
  fs.writeFileSync(requestFile, `${JSON.stringify(built.request, null, 2)}\n`);
  const res = await callJevAsync('decide', requestFile, env, { cwd: repo, track });
  if (!res.started) { finish(`jev: unavailable (${res.cause})`, res.cause); return; }
  record.called = true;
  record.questions = built.keys.length;
  if (res.response) fs.writeFileSync(path.join(dir, 'response.json'), `${JSON.stringify(res.response, null, 2)}\n`);
  if (!res.ok) { finish(`jev: no answer (${res.cause})`, res.cause); return; }
  record.model = res.model ?? null;
  const lines = built.keys.map(([id, criterion]) => {
    const d = res.decisions[id];
    record.answers.push({ ...(criterion !== null && { criterion }), value: d?.value ?? null, status: d?.status ?? null, probability: d?.probability ?? null });
    return kind === 'finding' ? `jev finding: ${word(kind, d)} ${shown(d)}` : `jev criterion #${criterion}: ${word(kind, d)} ${shown(d)}`;
  });
  finish([...lines, 'jev: advice only; decide on your own reading of the evidence.'].join('\n'));
}
