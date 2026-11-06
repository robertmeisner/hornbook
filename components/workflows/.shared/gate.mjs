// Deterministic gate for Archon bash nodes. Runs inside the run's worktree; uses Node built-ins only.
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const SHARED = '.archon/workflows/harness/.shared';
const sha256 = (d) => createHash('sha256').update(d).digest('hex');
const hashFile = (f) => sha256(fs.readFileSync(f).toString('latin1').replace(/\r\n/g, '\n'));
const readJson = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
const die = (msg) => { console.error(`GATE FAILED: ${msg}`); process.exit(1); };

function walk(dir, prefix = '') {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const rel = prefix ? `${prefix}/${e.name}` : e.name;
    return e.isDirectory() ? walk(path.join(dir, e.name), rel) : [rel];
  });
}

function coreDigest() {
  const plugins = (fs.existsSync('.claude/skills') ? fs.readdirSync('.claude/skills', { withFileTypes: true }) : []).filter((e) => e.isDirectory() && e.name.startsWith('hb-'));
  const paths = [
    ...plugins.flatMap((e) => walk(`.claude/skills/${e.name}`).map((f) => `.claude/skills/${e.name}/${f}`)),
    ...['.harness/bin', '.harness/rules'].flatMap((r) => walk(r).map((f) => `${r}/${f}`)),
    ...walk(SHARED).filter((f) => f !== 'jev.json').map((f) => `${SHARED}/${f}`),
  ].sort();
  return sha256(paths.map((p) => `${p}\0${hashFile(p)}\n`).join(''));
}

function verify(release, digest) {
  if (!fs.existsSync('.harness/ledger.json')) die('no .harness/ledger.json; activation is not committed and pushed');
  const ledger = readJson('.harness/ledger.json');
  if (ledger.release !== release) die(`worktree holds ${ledger.release}, workflow expects ${release}; activation not pushed`);
  const drift = Object.entries({ ...ledger.files, ...ledger.preexisting }).filter(([f, h]) => !fs.existsSync(f) || hashFile(f) !== h).map(([f]) => f);
  const roots = ['.archon/workflows/harness', '.harness/bin', ...(fs.existsSync('.harness/rules') ? fs.readdirSync('.harness/rules').map((d) => `.harness/rules/${d}`) : []), ...(fs.existsSync('.claude/skills') ? fs.readdirSync('.claude/skills', { withFileTypes: true }).filter((e) => e.isDirectory() && e.name.startsWith('hb-')).map((e) => `.claude/skills/${e.name}`) : [])];
  roots.push(...new Set(Object.keys({ ...ledger.files, ...ledger.preexisting }).map((f) => f.match(/^(\.(?:agents|claude)\/skills\/[^/]+)\//)?.[1]).filter(Boolean)));
  for (const root of roots) for (const f of walk(root)) { const rel = `${root}/${f}`; if (!ledger.files[rel] && !ledger.preexisting?.[rel]) drift.push(rel); }
  if (drift.length) die(`harness surfaces drifted: ${drift.join(', ')}`);
  if (coreDigest() !== digest) die('core digest differs from the digest built into this workflow');
  console.log(`harness ${release} verified`);
}

// The slow lines of one result, from its recorded fields and the budget recorded with them.
function slow(r) {
  const s = (ms) => (ms / 1000).toFixed(1);
  if (r.slowCheck) console.log(`slow check ${r.name}: ${s(r.durationMs)} s, budget ${String(r.testBudget?.suiteSeconds)} s`);
  for (const f of r.slowFiles ?? []) console.log(`slow test file ${f.file}: ${s(f.ms)} s, budget ${String(r.testBudget?.fileSeconds)} s`);
}

// A result is reusable only for the same committed tree, checks and release, on a clean worktree, after a pass.
function checks(outDir, step = null, flag) {
  if (step?.startsWith('--')) die('usage: checks <outDir> [<step>] [--reuse]');
  const out = (...a) => { const r = git(...a); return r.status === 0 ? r.stdout.trim() || null : null; };
  const head = out('rev-parse', 'HEAD'), tree = out('rev-parse', 'HEAD^{tree}');
  const st = git('status', '--porcelain');
  const clean = st.status === 0 && !st.stdout.trim();
  const release = fs.existsSync(`${SHARED}/identity.json`) ? readJson(`${SHARED}/identity.json`).release ?? null : null;
  const config = readJson(`${SHARED}/checks.json`);
  const list = Object.entries(config);
  const key = tree && clean && release ? sha256(JSON.stringify([tree, config, release])).slice(0, 32) : null;
  const file = path.join(outDir, 'checks.json');
  let prev = null;
  try { prev = readJson(file); } catch {}
  if (flag === '--reuse' && key && list.length && Array.isArray(prev) && prev.length === list.length && prev.every((r) => r?.exitCode === 0 && r.key === key)) {
    fs.writeFileSync(file, JSON.stringify(prev.map((r) => ({ ...r, reused: true })), null, 2));
    console.log(`checks key ${key} reused from ${prev[0].step}`);
    for (const r of prev) { console.log(`reused ${r.name} (${r.command})`); slow(r); }
    return;
  }
  console.log(`checks key ${key ?? 'none'}`);
  // Time budgets only report; they never change an exit code or the key. test-budget.json is not in the key.
  let budget = {};
  try { budget = readJson(`${SHARED}/test-budget.json`); } catch {}
  const on = (s) => typeof s === 'number' && s > 0;
  const reporter = pathToFileURL(path.join(import.meta.dirname, 'file-times.mjs')).href;
  const flags = `--test-reporter=spec --test-reporter-destination=stdout --test-reporter=${reporter} --test-reporter-destination=stdout`;
  const env = on(budget.fileSeconds) ? { ...process.env, NODE_OPTIONS: [process.env.NODE_OPTIONS, flags].filter(Boolean).join(' ') } : process.env;
  const results = [];
  for (const [name, command] of list) {
    const t = performance.now();
    const res = spawnSync(command, { shell: true, encoding: 'utf8', maxBuffer: 1 << 28, env });
    const durationMs = Math.round(performance.now() - t);
    const log = path.join(outDir, `check-${name}.log`);
    const text = `${res.stdout ?? ''}${res.stderr ?? ''}`;
    fs.writeFileSync(log, text);
    // Read only the lines of the reporter the gate added; the last line for a path is the gate's own.
    const fileMs = {};
    if (env !== process.env) for (const m of text.matchAll(/^# hb-test-file (\d+) (.+)$/gm)) fileMs[m[2]] = Number(m[1]);
    const slowCheck = on(budget.suiteSeconds) && durationMs > budget.suiteSeconds * 1000;
    const slowFiles = on(budget.fileSeconds) ? Object.entries(fileMs).filter(([, ms]) => ms > budget.fileSeconds * 1000).sort((a, b) => b[1] - a[1]).map(([file, ms]) => ({ file, ms })) : [];
    const r = { name, command, exitCode: res.status, log, head, tree, key, step, reused: false, durationMs, ...(Object.keys(fileMs).length && { fileMs }), slowCheck, slowFiles };
    // A slow result keeps the budget it was judged against, so a reused result prints the same lines.
    if (slowCheck || slowFiles.length) r.testBudget = { suiteSeconds: budget.suiteSeconds ?? null, fileSeconds: budget.fileSeconds ?? null };
    results.push(r);
    console.log(`${res.status === 0 ? 'pass' : 'FAIL'} ${name} (${command})`);
    slow(r);
    if (res.status !== 0) console.log(text.replace(/^# hb-test-file .*\r?\n?/gm, '').slice(-2000));
  }
  fs.writeFileSync(file, JSON.stringify(results, null, 2));
  if (!list.length) die('set checks in harness.json');
  if (results.some((r) => r.exitCode !== 0)) process.exit(1);
}

// The rule an honest build follows; the three violation messages below carry it.
const DURING = 'While the run is going, work only from the claim baseline; do not merge, rebase, pull or cherry-pick another branch into the task branch; the coordinator integrates afterwards.';

// A build may only add its own work on the claim baseline. hb run sets HB_INTEGRATION_BRANCH from the
// task's integration field (main when empty); a node never sets it.
function commits(base) {
  const git = (...a) => spawnSync('git', ['rev-list', ...a], { encoding: 'utf8' });
  const res = git('--count', `${base}..HEAD`);
  if (res.status !== 0) die(`cannot compare with ${base}: ${res.stderr.trim()}`);
  const count = res.stdout.trim();
  if (Number(count) === 0) die(`no commits on this branch since ${base}`);
  const integration = (process.env.HB_INTEGRATION_BRANCH ?? '').trim();
  if (!integration) die("HB_INTEGRATION_BRANCH is not set: start the run through hb run harness-task --task <ID> --as <actor>, or set it to the task's integration branch");
  const ref = `origin/${integration}`;
  if (spawnSync('git', ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], { encoding: 'utf8' }).status !== 0) {
    die(`cannot resolve ${ref}: push that branch or correct the task's integration field, then run again`);
  }
  const list = (...a) => {
    const r = git(...a);
    if (r.status !== 0) die(`cannot read this branch against ${base}: ${r.stderr.trim()}`);
    return r.stdout.trim().split('\n').filter(Boolean);
  };
  const sha = (c) => c.slice(0, 7);
  const merges = list('--merges', `${base}..HEAD`);
  if (merges.length) die(`this branch holds merge commit ${sha(merges[0])} since ${base}: another branch's commit came into this branch. ${DURING}`);
  const theirs = new Set(list(ref, '--not', base));
  const shared = list('HEAD', '--not', base).find((c) => theirs.has(c));
  if (shared) die(`this branch holds another branch's commit ${sha(shared)} from ${ref} beyond ${base}. ${DURING}`);
  // A cherry-picked commit has a new hash, so reachability misses it; git cherry finds the same patch.
  const cherry = spawnSync('git', ['cherry', '-v', ref, 'HEAD'], { encoding: 'utf8' });
  if (cherry.status !== 0) die(`cannot compare this branch with ${ref}: ${cherry.stderr.trim()}`);
  const copied = cherry.stdout.split('\n').find((l) => l.startsWith('- '));
  if (copied) die(`this branch holds ${sha(copied.split(/\s+/)[1])}, whose patch is already on ${ref}. ${DURING}`);
  console.log(`${count} commit(s) since ${base}`);
}

function provenance(outDir, runId, workflow, task) {
  const git = (...a) => spawnSync('git', a, { encoding: 'utf8' }).stdout.trim();
  const identity = readJson(`${SHARED}/identity.json`);
  const active = readJson('.harness/active.json');
  if (active.release !== identity.release || active.lockFingerprint !== identity.lockFingerprint) die('active release does not match workflow identity');
  const record = {
    run: runId, workflow, task, baseline: git('rev-parse', 'HEAD'), branch: git('branch', '--show-current'),
    release: identity.release, lockFingerprint: identity.lockFingerprint, builder: active.builder,
    workflowDigest: hashFile(path.join('.archon/workflows/harness', workflow, `${workflow}.yaml`)),
    provider: identity.provider, requestedModel: identity.model, effort: identity.effort,
    node: process.version, startedAt: new Date().toISOString(),
  };
  fs.writeFileSync(path.join(outDir, 'provenance.json'), JSON.stringify(record, null, 2));
  console.log(JSON.stringify({ release: record.release, baseline: record.baseline }));
}

const git = (...a) => spawnSync('git', a, { encoding: 'utf8' });
const stdin = () => fs.readFileSync(0, 'utf8');
const writeJson = (file, data) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`); };
const MATERIAL = new Set(['blocker', 'should']);
// SIZE is the gate's own finding; one a model writes is dropped.
const notSize = (findings) => (findings ?? []).filter((f) => f.id !== 'SIZE');
// Raw bytes, no line-ending conversion: the host compares this with the hash it computes from the same file.
const hash32 = (f) => sha256(fs.readFileSync(f)).slice(0, 32);

// A round save must come from the workflow's own bash node for that round; Archon sets both variables for every node.
function roundCall(node, raw) {
  const run = process.env.WORKFLOW_ID;
  if (!run) die('caller: WORKFLOW_ID is not set');
  if (!process.env.ARCHON_NODE_EXECUTION) die('caller: ARCHON_NODE_EXECUTION is not set');
  let caller;
  try { caller = JSON.parse(process.env.ARCHON_NODE_EXECUTION); } catch { die('caller: ARCHON_NODE_EXECUTION is not JSON'); }
  if (caller?.runId !== run) die(`caller: run ${caller?.runId} is not ${run}`);
  if (!/^[1-9]\d*$/.test(raw ?? '')) die(`round: ${raw ?? 'missing'} is not a positive integer`);
  const n = Number(raw);
  if (caller.path !== `${node}-r${n}`) die(`caller: node ${caller.path} is not ${node}-r${n}`);
  return n;
}

function currentRound(outDir, n) {
  const file = path.join(outDir, 'round/round.json');
  if (!fs.existsSync(file)) die(`round: no round/round.json for round ${n}`);
  const round = readJson(file);
  if (round.n !== n) die(`round: round/round.json is round ${round.n}, not ${n}`);
  return round;
}

// The run's own baseline, recorded by the provenance node; Archon has no variable for it.
function untouched(outDir) {
  const { baseline } = readJson(path.join(outDir, 'provenance.json'));
  const res = git('diff', '--quiet', baseline, 'HEAD', '--', 'backlog');
  if (res.status !== 0) die(`this run changed backlog/ since ${baseline}; the backlog is written only by the task script on the host`);
  console.log('backlog untouched');
}

function head(outDir) {
  writeJson(path.join(outDir, 'review-head.json'), { head: git('rev-parse', 'HEAD').stdout.trim(), tree: git('rev-parse', 'HEAD^{tree}').stdout.trim() });
}

function saveReview(outDir, raw) {
  const n = roundCall('save-review', raw);
  const file = (k) => path.join(outDir, 'reviews', `${String(k).padStart(2, '0')}.json`);
  if (fs.existsSync(file(n))) die(`round: review ${n} is already saved`);
  if (n > 1 && !fs.existsSync(file(n - 1))) die(`round: review ${n - 1} is not saved`);
  const out = JSON.parse(stdin());
  writeJson(file(n), { n, ...readJson(path.join(outDir, 'review-head.json')), verdict: out.verdict, findings: out.findings ?? [] });
  console.log(`review ${n}: ${out.verdict}, ${(out.findings ?? []).length} finding(s)`);
}

// Quiet exit code for until_bash: the latest review approved the current HEAD.
function approved(outDir) {
  const dir = path.join(outDir, 'reviews');
  const last = fs.existsSync(dir) ? fs.readdirSync(dir).sort().pop() : null;
  if (!last) process.exit(1);
  const r = readJson(path.join(dir, last));
  const now = git('rev-parse', 'HEAD').stdout.trim();
  if (r.verdict !== 'approve' || r.head !== now) process.exit(1);
  console.log(`review ${r.n} approved ${now}`);
}

const refLock = () => import(pathToFileURL(path.resolve('.harness/bin/lib/ref-lock.mjs')).href);
// A fetch that loses a ref-lock race with another git process in this repository is tried again, as hb task does.
async function fetchRefs(fail, refspec) {
  const { isLockRace, lockRetry, LOCK_ATTEMPTS } = await refLock();
  const res = lockRetry(() => { const r = git('fetch', '-q', 'origin', refspec); return { ok: r.status === 0, err: (r.stderr ?? '').trim() }; });
  if (!res.ok) die(isLockRace(res.err) ? `${fail} after ${LOCK_ATTEMPTS} attempts: ${res.err}` : `${fail}: ${res.err}`);
}

async function loadTask(outDir, args) {
  const id = String(args).trim().split(/\s+/)[0];
  if (!id) die('message must start with the task id');
  await fetchRefs('cannot fetch the ledger', '+refs/heads/hb/*:refs/remotes/origin/hb/*');
  const res = spawnSync(process.execPath, ['.harness/bin/task.mjs', 'show', id, '--ref', 'origin/hb/backlog', '--json'], { encoding: 'utf8' });
  if (res.status !== 0) die(`cannot load ${id}: ${res.stderr.trim()}`);
  fs.writeFileSync(path.join(outDir, 'task.json'), res.stdout);
  const task = JSON.parse(res.stdout);
  console.log(`${id} version ${task.version.slice(0, 12)} at ledger ${task.ledger.slice(0, 12)}`);
}

const format = () => import(pathToFileURL(path.resolve('.harness/bin/lib/format.mjs')).href);
const byNumber = (a, b) => parseInt(a, 10) - parseInt(b, 10) || (a < b ? -1 : 1);
const draftNames = (dir) => (fs.existsSync(dir) ? fs.readdirSync(dir).sort(byNumber) : []);
// The split drafts 1.md..m.md in order, each by its raw-byte hash; the host recomputes it from rounds/<n>/split/.
const splitHash = (dir, names) => sha256(names.map((f) => `${f}\0${hash32(path.join(dir, f))}\n`).join('')).slice(0, 32);

// The run-text budget load-task recorded with the task.
function budgetOf(outDir) {
  const budget = readJson(path.join(outDir, 'task.json')).size?.budget;
  if (!Number.isInteger(budget) || budget <= 0) die('task.json has no size budget');
  return budget;
}

// The run-text size of round n's proposal and of each of its split drafts.
async function roundSizes(outDir, n) {
  const maxRunChars = budgetOf(outDir);
  const { parseTask, taskVersion, taskSize } = await format();
  const dir = path.join(outDir, 'rounds', String(n));
  const files = [['proposal.md', 'proposal'], ...draftNames(path.join(dir, 'split')).map((f) => [`split/${f}`, `split ${parseInt(f, 10)}`])];
  return files.map(([name, label]) => {
    const p = parseTask(fs.readFileSync(path.join(dir, name), 'utf8'));
    return { name, label, size: taskSize({ id: p.meta.id, version: taskVersion(p), title: p.meta.title, sections: p.sections }, { maxRunChars }) };
  });
}

// Each round starts when a proposal passes the format check; reviews of that round attach to it.
async function proposal(outDir, raw) {
  const n = roundCall('check-proposal', raw);
  const { parseTask, taskVersion, proposalProblems } = await format();
  const task = readJson(path.join(outDir, 'task.json'));
  budgetOf(outDir);
  const file = path.join(outDir, 'proposal.md');
  if (!fs.existsSync(file)) die('the drafter wrote no proposal.md');
  const text = fs.readFileSync(file, 'utf8');
  let parsed;
  try { parsed = parseTask(text); } catch (e) { die(`proposal.md is not a task file: ${e.message}`); }
  if (parsed.meta.id !== task.id) die(`proposal.md has id ${parsed.meta.id}, expected ${task.id}`);
  if (parsed.meta.po !== task.meta.po || parsed.meta.owner !== task.meta.owner) die('the proposal must keep the task\'s po and owner');
  // A proposal that would lose text when read back is refused before anything is written.
  const problems = proposalProblems(text);
  if (problems.length) die(`proposal.md refused: ${problems.join('; ')}`);
  // Split drafts are the children of a task too large to fit its budget: split/1.md, split/2.md, ...
  const split = path.join(outDir, 'split');
  const drafts = draftNames(split);
  drafts.forEach((f, i) => {
    if (f !== `${i + 1}.md` || !fs.statSync(path.join(split, f)).isFile()) die(`split/${f}: drafts are files named 1.md, 2.md, ... without gaps, and ${i + 1}.md is not there`);
    let child;
    try { child = parseTask(fs.readFileSync(path.join(split, f), 'utf8')); } catch (e) { die(`split/${f}: not a task file: ${e.message}`); }
    if (child.meta.id !== `${task.id}.${i + 1}`) die(`split/${f}: id ${child.meta.id}, expected ${task.id}.${i + 1}`);
    if (child.meta.po !== task.meta.po || child.meta.owner !== task.meta.owner) die(`split/${f}: a draft must keep the task's po and owner`);
  });
  const rounds = path.join(outDir, 'rounds');
  const dir = path.join(rounds, String(n));
  if (fs.existsSync(path.join(dir, 'round.json'))) die(`round: round ${n} is already saved`);
  if (n > 1 && !fs.existsSync(path.join(rounds, String(n - 1), 'round.json'))) die(`round: round ${n - 1} is not saved`);
  fs.mkdirSync(dir, { recursive: true });
  fs.copyFileSync(file, path.join(dir, 'proposal.md'));
  // The drafts belong to this round only; a later round has drafts only if its drafter writes them again.
  fs.rmSync(path.join(dir, 'split'), { recursive: true, force: true });
  if (drafts.length) fs.renameSync(split, path.join(dir, 'split'));
  else fs.rmSync(split, { recursive: true, force: true });
  fs.rmSync(path.join(outDir, 'round'), { recursive: true, force: true });
  writeJson(path.join(outDir, 'round/round.json'), { n, version: taskVersion(parsed) });
  writeJson(path.join(dir, 'round.json'), { n, version: taskVersion(parsed) });
  // The host reads the first two lines from Archon's 200-character output preview; the size lines may be cut off.
  console.log(`round ${n}: proposal version ${taskVersion(parsed)} sha256 ${hash32(path.join(dir, 'proposal.md'))}`);
  if (drafts.length) console.log(`round ${n}: split ${drafts.length} sha256 ${splitHash(path.join(dir, 'split'), drafts)}`);
  for (const { label, size } of await roundSizes(outDir, n)) console.log(`round ${n}: ${label} size ${size.chars} of ${size.budget} characters`);
}

function saveGrill(outDir, node, raw) {
  const round = currentRound(outDir, roundCall('save-grills', raw));
  const out = JSON.parse(stdin());
  const data = { node, round: round.n, version: round.version, findings: notSize(out.findings) };
  const saved = path.join(outDir, 'rounds', String(round.n), `${node}.json`);
  writeJson(path.join(outDir, 'round', `${node}.json`), data);
  writeJson(saved, data);
  console.log(`${node} round ${round.n} sha256 ${hash32(saved)}`);
}

async function saveSynthesis(outDir, raw) {
  const round = currentRound(outDir, roundCall('save-synthesis', raw));
  const out = JSON.parse(stdin());
  const data = { round: round.n, version: round.version, findings: notSize(out.findings) };
  const over = (await roundSizes(outDir, round.n)).filter((x) => x.size.over);
  if (over.length) {
    const files = over.map(({ name, size }) => `${name} is ${size.chars} characters, over the budget of ${size.budget}; largest sections: ${size.largest.map((s) => `${s.section} ${s.chars}`).join(', ')}`);
    data.findings.push({ id: 'SIZE', severity: 'blocker', text: `${files.join('. ')}. Tighten or replace text, or split the task.` });
  }
  writeJson(path.join(outDir, 'synthesis.json'), data);
  writeJson(path.join(outDir, 'rounds', String(round.n), 'synthesis.json'), data);
  const material = data.findings.filter((f) => MATERIAL.has(f.severity)).length;
  console.log(`round ${round.n}: ${material} material finding(s)`);
}

// Quiet exit code for until_bash: the latest round's reviewers and synthesis left nothing material,
// and its proposal and split drafts fit the budget. Size is decided from the round's own files, never a saved SIZE finding.
async function settled(outDir) {
  const file = path.join(outDir, 'synthesis.json');
  if (!fs.existsSync(file)) process.exit(1);
  const s = readJson(file);
  const round = readJson(path.join(outDir, 'round/round.json'));
  const grills = ['grill-structure', 'grill-risk'].map((n) => readJson(path.join(outDir, 'round', `${n}.json`)));
  const material = [s, ...grills].flatMap((x) => x.findings).filter((f) => MATERIAL.has(f.severity) && f.id !== 'SIZE');
  if (s.round !== round.n || material.length) process.exit(1);
  if ((await roundSizes(outDir, round.n)).some((x) => x.size.over)) process.exit(1);
  console.log(`round ${round.n} settled`);
}

const adjudicate = () => import(pathToFileURL(path.resolve('.harness/bin/lib/adjudicate.mjs')).href);

// Snapshots the open material findings for "<id> <subject>" and copies each source receipt, checking its hash.
async function loadFindings(outDir, args) {
  const [id, subject] = String(args).trim().split(/\s+/);
  if (!id || !subject) die('message must be "<task id> <task|code>"');
  await fetchRefs('cannot fetch', '+refs/heads/*:refs/remotes/origin/*');
  const res = spawnSync(process.execPath, ['.harness/bin/task.mjs', 'findings', id, '--subject', subject, '--ref', 'origin/hb/backlog', '--json'], { encoding: 'utf8' });
  if (res.status !== 0) die(`cannot load findings for ${id}: ${res.stderr.trim()}`);
  const selection = JSON.parse(res.stdout);
  if (selection.condition === 'PAUSED') die(`${id} is paused`);
  if (!selection.findings.length) die(`${id} has no open material ${subject} findings`);
  for (const receipt of new Set(selection.findings.map((f) => f.receipt))) {
    const blob = spawnSync('git', ['cat-file', 'blob', `${selection.ledger}:${receipt}`], { maxBuffer: 1 << 28 });
    if (blob.status !== 0) die(`source receipt ${receipt} is unavailable at ledger ${selection.ledger}`);
    if (sha256(blob.stdout) !== selection.findings.find((f) => f.receipt === receipt).hash) die(`source receipt ${receipt} does not match its hash`);
    fs.mkdirSync(path.dirname(path.join(outDir, 'evidence', receipt)), { recursive: true });
    fs.writeFileSync(path.join(outDir, 'evidence', receipt), blob.stdout);
  }
  // Code findings are judged at the head they describe, so each head must be readable here.
  for (const h of new Set(selection.findings.map((f) => f.head).filter(Boolean))) if (git('cat-file', '-e', `${h}^{commit}`).status !== 0) die(`reviewed head ${h} is not available`);
  writeJson(path.join(outDir, 'selection.json'), selection);
  const show = spawnSync(process.execPath, ['.harness/bin/task.mjs', 'show', id, '--ref', selection.ledger, '--json'], { encoding: 'utf8' });
  if (show.status !== 0) die(`cannot load ${id}: ${show.stderr.trim()}`);
  fs.writeFileSync(path.join(outDir, 'evidence', 'task.json'), show.stdout);
  // The task file itself, byte for byte, so the proposer can read and cite it as evidence/<file>.
  const { file } = JSON.parse(show.stdout);
  const taskBlob = spawnSync('git', ['cat-file', 'blob', `${selection.ledger}:${file}`], { maxBuffer: 1 << 28 });
  if (taskBlob.status !== 0) die(`task file ${file} is unavailable at ledger ${selection.ledger}`);
  fs.mkdirSync(path.dirname(path.join(outDir, 'evidence', file)), { recursive: true });
  fs.writeFileSync(path.join(outDir, 'evidence', file), taskBlob.stdout);
  console.log(`${id} ${subject}: ${selection.findings.length} open material finding(s) at ledger ${selection.ledger.slice(0, 12)}`);
}

async function checkAdjudication(outDir, bytes) {
  const { checkProposal, evidenceProblems } = await adjudicate();
  const selection = readJson(path.join(outDir, 'selection.json'));
  const { run } = readJson(path.join(outDir, 'provenance.json'));
  const { proposal, digest, problems } = checkProposal(bytes, { run, task: selection.id, subject: selection.subject, taskVersion: selection.taskVersion, selection: selection.findings });
  if (proposal && !problems.length) problems.push(...evidenceProblems(proposal, { artifacts: outDir, repo: '.' }));
  if (problems.length) die(`proposal refused: ${problems.join('; ')}`);
  return digest;
}

// Turns the proposer's output into proposal.json; nothing is written unless every check passes.
async function saveAdjudication(outDir) {
  const { buildProposal } = await adjudicate();
  const file = path.join(outDir, 'proposal.json');
  fs.rmSync(file, { force: true });
  let output;
  try { output = JSON.parse(stdin()); } catch (e) { die(`the proposer output is not JSON: ${e.message}`); }
  const bytes = buildProposal(readJson(path.join(outDir, 'selection.json')), output, readJson(path.join(outDir, 'provenance.json')).run);
  const digest = await checkAdjudication(outDir, bytes);
  fs.writeFileSync(file, bytes);
  console.log(`proposal sha256 ${digest}`);
}

async function finalAdjudication(outDir) {
  const file = path.join(outDir, 'proposal.json');
  if (!fs.existsSync(file)) die('no proposal.json');
  console.log(`proposal sha256 ${await checkAdjudication(outDir, fs.readFileSync(file))}`);
}

const jev = () => import(pathToFileURL(path.resolve('.harness/bin/lib/jev.mjs')).href);

// The optional Jev path of harness-adjudicate. It answers `jev` only with a converted proposal that the
// same save-adjudication checks accept; every other outcome answers `agent`, records its cause and never
// fails the run. Gates and receipts never read jev/; only this node and the run's route line do.
async function jevAdjudicate(outDir) {
  const dir = path.join(outDir, 'jev');
  fs.rmSync(dir, { recursive: true, force: true });
  const route = (data) => writeJson(path.join(dir, 'route.json'), data);
  const fallback = (cause) => {
    console.error(`jev: ${cause}`);
    route({ route: 'agent', cause });
    console.log('agent');
  };
  try {
    const J = await jev();
    const selection = readJson(path.join(outDir, 'selection.json'));
    const taskFile = readJson(path.join(outDir, 'evidence/task.json')).file;
    const taskText = fs.readFileSync(path.join(outDir, 'evidence', taskFile), 'utf8');
    const receipts = new Map();
    for (const f of selection.findings) if (!receipts.has(f.receipt)) receipts.set(f.receipt, fs.readFileSync(path.join(outDir, 'evidence', f.receipt), 'utf8'));
    const input = selection.findings.map((f) => {
      const candidates = [
        { ref: `evidence/${taskFile}`, text: taskText },
        { ref: `evidence/${f.receipt}`, text: receipts.get(f.receipt) },
      ];
      if (selection.subject === 'code') {
        const files = J.codeFilesAt('.', f.head, f.text);
        if (!files.length) throw Object.assign(new Error(`code finding ${f.finding} names no file at its head`), { fallback: true });
        for (const x of files) candidates.push({ ref: `${f.head}:${x.path}`, text: x.text });
      }
      return { receipt: f.receipt, finding: f.finding, severity: f.severity, text: f.text, source: { ref: `evidence/${f.receipt}`, text: receipts.get(f.receipt) }, candidates };
    });
    const { request } = J.adjudicationRequest({
      goal: 'Propose one disposition (accepted, rejected or deferred) for every open finding, citing the evidence that settles it.',
      task: { ref: `evidence/${taskFile}`, text: taskText },
      findings: input,
    });
    const requestFile = path.join(dir, 'request.json');
    writeJson(requestFile, request);
    const size = J.requestSize(request);
    if (size > J.MAX_REQUEST_CHARS) return fallback(`the request is ${size} characters, over the limit of ${J.MAX_REQUEST_CHARS}`);
    const res = J.callJev('decide', requestFile, process.env);
    if (!res.ok) return fallback(res.cause);
    if (typeof res.model !== 'string' || !res.model.trim()) return fallback('Jev answered without naming its model');
    writeJson(path.join(dir, 'response.json'), res.response);
    if (!J.allSelected(res.decisions, input.length)) return fallback(`Jev needs review on ${J.needsReview(res.decisions, input.length).join(', ')}`);
    const run = readJson(path.join(outDir, 'provenance.json')).run;
    const { buildProposal, checkProposal, evidenceProblems } = await adjudicate();
    const bytes = buildProposal(selection, J.toProposalOutput(input, res.decisions, { model: res.model }), run);
    const { proposal, problems } = checkProposal(bytes, { run, task: selection.id, subject: selection.subject, taskVersion: selection.taskVersion, selection: selection.findings });
    if (proposal && !problems.length) problems.push(...evidenceProblems(proposal, { artifacts: outDir, repo: '.' }));
    if (problems.length) return fallback(`the Jev proposal failed the proposal checks: ${problems.join('; ')}`);
    fs.writeFileSync(path.join(dir, 'output.json'), bytes);
    route({ route: 'jev', model: res.model });
    console.log('jev');
  } catch (e) {
    fallback(e.fallback ? e.message : `Jev step failed: ${e.message}`);
  }
}

// harness-integrate: the run message hb builds, "<task> target=<sha> reviewed=<sha> launch=<id> actor=<host>:<name>".
// The actor is part of Archon's record of the run, so a finish can check the launch actor without trusting the journal.
function integrateArgs(message) {
  const m = String(message ?? '').trim().match(/^(\S+) target=([0-9a-f]{40}) reviewed=([0-9a-f]{40}) launch=([\w-]+) actor=(\S+)$/);
  if (!m) die('the run message is not "<task> target=<sha> reviewed=<sha> launch=<id> actor=<host>:<name>"');
  return { task: m[1], target: m[2], reviewed: m[3] };
}
const gitOut = (...a) => { const r = git(...a); return r.status === 0 ? r.stdout.trim() : null; };
const IDENTITY = { GIT_AUTHOR_NAME: 'hb-integrate', GIT_AUTHOR_EMAIL: 'hb-integrate@localhost', GIT_COMMITTER_NAME: 'hb-integrate', GIT_COMMITTER_EMAIL: 'hb-integrate@localhost' };

// A real two-parent merge of the reviewed head into the pinned target, in this worktree only. It never writes the
// backlog, pushes or judges authority; a conflict is aborted so the worktree stays clean.
function integrateMerge(message) {
  const { task, target, reviewed } = integrateArgs(message);
  if (gitOut('rev-parse', 'HEAD') !== target) die(`HEAD is not the pinned target ${target}`);
  if (git('status', '--porcelain').stdout.trim()) die('the worktree is not clean');
  if (git('merge-base', '--is-ancestor', reviewed, target).status === 0) die(`the target already contains ${reviewed}`);
  const res = spawnSync('git', ['-c', 'commit.gpgsign=false', 'merge', '--no-ff', '--no-edit', '--no-verify', '-m', `Integrate ${task} (${reviewed.slice(0, 12)})`, reviewed],
    { encoding: 'utf8', env: { ...process.env, ...IDENTITY } });
  if (res.status !== 0) {
    git('merge', '--abort');
    die(`merging ${reviewed} into ${target} failed: ${(res.stdout + res.stderr).trim().split('\n').slice(-3).join(' ')}`);
  }
  console.log(`merged ${reviewed} into ${target}: ${gitOut('rev-parse', 'HEAD')}`);
}

// The candidate is exactly that merge: parents [target, reviewed], git's own merge tree, and a clean worktree.
function integrateCandidate(message) {
  const { target, reviewed } = integrateArgs(message);
  const head = gitOut('rev-parse', 'HEAD');
  const parents = (gitOut('rev-list', '--parents', '-n', '1', 'HEAD') ?? '').split(' ').slice(1);
  if (parents.join(' ') !== `${target} ${reviewed}`) die(`HEAD ${head} has parents ${parents.join(' ') || 'none'}, not ${target} ${reviewed}`);
  const merged = gitOut('merge-tree', '--write-tree', target, reviewed)?.split('\n')[0];
  const tree = gitOut('rev-parse', 'HEAD^{tree}');
  if (!merged || merged !== tree) die(`HEAD tree ${tree} is not the merge tree ${merged ?? '(conflict)'} of ${target} and ${reviewed}`);
  if (git('status', '--porcelain').stdout.trim()) die('the worktree is not clean');
  console.log(`candidate ${head} tree ${tree}`);
}

const [cmd, ...args] = process.argv.slice(2);
if (cmd === 'verify') verify(...args);
else if (cmd === 'checks') checks(...args);
else if (cmd === 'commits') commits(...args);
else if (cmd === 'provenance') provenance(...args);
else if (cmd === 'untouched') untouched(...args);
else if (cmd === 'integrate-merge') integrateMerge(args.join(' '));
else if (cmd === 'integrate-candidate') integrateCandidate(args.join(' '));
else if (cmd === 'head') head(...args);
else if (cmd === 'save-review') saveReview(...args);
else if (cmd === 'approved') approved(...args);
else if (cmd === 'load-task') await loadTask(args[0], args.slice(1).join(' '));
else if (cmd === 'proposal') await proposal(...args);
else if (cmd === 'save-grill') saveGrill(...args);
else if (cmd === 'save-synthesis') await saveSynthesis(...args);
else if (cmd === 'settled') await settled(...args);
else if (cmd === 'load-findings') await loadFindings(args[0], args.slice(1).join(' '));
else if (cmd === 'save-adjudication') await saveAdjudication(...args);
else if (cmd === 'check-adjudication') await finalAdjudication(...args);
else if (cmd === 'jev-adjudicate') await jevAdjudicate(...args);
else die(`unknown command ${cmd}`);
