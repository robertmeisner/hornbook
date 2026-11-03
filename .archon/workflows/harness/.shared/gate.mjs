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
    ...walk(SHARED).map((f) => `${SHARED}/${f}`),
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

function checks(outDir) {
  const list = Object.entries(readJson(`${SHARED}/checks.json`));
  const results = [];
  for (const [name, command] of list) {
    const res = spawnSync(command, { shell: true, encoding: 'utf8', maxBuffer: 1 << 28 });
    const log = path.join(outDir, `check-${name}.log`);
    fs.writeFileSync(log, `${res.stdout ?? ''}${res.stderr ?? ''}`);
    results.push({ name, command, exitCode: res.status, log });
    console.log(`${res.status === 0 ? 'pass' : 'FAIL'} ${name} (${command})`);
    if (res.status !== 0) console.log(fs.readFileSync(log, 'utf8').slice(-2000));
  }
  fs.writeFileSync(path.join(outDir, 'checks.json'), JSON.stringify(results, null, 2));
  if (!list.length) die('set checks in harness.json');
  if (results.some((r) => r.exitCode !== 0)) process.exit(1);
}

function commits(base) {
  const res = spawnSync('git', ['rev-list', '--count', `${base}..HEAD`], { encoding: 'utf8' });
  if (res.status !== 0) die(`cannot compare with ${base}: ${res.stderr.trim()}`);
  if (Number(res.stdout) === 0) die(`no commits on this branch since ${base}`);
  console.log(`${res.stdout.trim()} commit(s) since ${base}`);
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

function saveReview(outDir) {
  const out = JSON.parse(stdin());
  const dir = path.join(outDir, 'reviews');
  const n = fs.existsSync(dir) ? fs.readdirSync(dir).length + 1 : 1;
  writeJson(path.join(dir, `${String(n).padStart(2, '0')}.json`), { n, ...readJson(path.join(outDir, 'review-head.json')), verdict: out.verdict, findings: out.findings ?? [] });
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

function loadTask(outDir, args) {
  const id = String(args).trim().split(/\s+/)[0];
  if (!id) die('message must start with the task id');
  const fetched = git('fetch', '-q', 'origin', '+refs/heads/hb/*:refs/remotes/origin/hb/*');
  if (fetched.status !== 0) die(`cannot fetch the ledger: ${fetched.stderr.trim()}`);
  const res = spawnSync(process.execPath, ['.harness/bin/task.mjs', 'show', id, '--ref', 'origin/hb/backlog', '--json'], { encoding: 'utf8' });
  if (res.status !== 0) die(`cannot load ${id}: ${res.stderr.trim()}`);
  fs.writeFileSync(path.join(outDir, 'task.json'), res.stdout);
  const task = JSON.parse(res.stdout);
  console.log(`${id} version ${task.version.slice(0, 12)} at ledger ${task.ledger.slice(0, 12)}`);
}

// Each round starts when a proposal passes the format check; reviews of that round attach to it.
async function proposal(outDir) {
  const { parseTask, taskVersion } = await import(pathToFileURL(path.resolve('.harness/bin/lib/format.mjs')).href);
  const task = readJson(path.join(outDir, 'task.json'));
  const file = path.join(outDir, 'proposal.md');
  if (!fs.existsSync(file)) die('the drafter wrote no proposal.md');
  const text = fs.readFileSync(file, 'utf8');
  let parsed;
  try { parsed = parseTask(text); } catch (e) { die(`proposal.md is not a task file: ${e.message}`); }
  if (parsed.meta.id !== task.id) die(`proposal.md has id ${parsed.meta.id}, expected ${task.id}`);
  if (parsed.meta.po !== task.meta.po || parsed.meta.owner !== task.meta.owner) die('the proposal must keep the task\'s po and owner');
  const rounds = path.join(outDir, 'rounds');
  const n = fs.existsSync(rounds) ? fs.readdirSync(rounds).length + 1 : 1;
  fs.mkdirSync(path.join(rounds, String(n)), { recursive: true });
  fs.copyFileSync(file, path.join(rounds, String(n), 'proposal.md'));
  fs.rmSync(path.join(outDir, 'round'), { recursive: true, force: true });
  writeJson(path.join(outDir, 'round/round.json'), { n, version: taskVersion(parsed) });
  console.log(`round ${n}: proposal version ${taskVersion(parsed).slice(0, 12)}`);
}

function saveGrill(outDir, node) {
  const out = JSON.parse(stdin());
  const round = readJson(path.join(outDir, 'round/round.json'));
  const data = { node, round: round.n, version: round.version, findings: out.findings ?? [] };
  writeJson(path.join(outDir, 'round', `${node}.json`), data);
  writeJson(path.join(outDir, 'rounds', String(round.n), `${node}.json`), data);
}

function saveSynthesis(outDir) {
  const out = JSON.parse(stdin());
  const round = readJson(path.join(outDir, 'round/round.json'));
  const data = { round: round.n, version: round.version, findings: out.findings ?? [] };
  writeJson(path.join(outDir, 'synthesis.json'), data);
  writeJson(path.join(outDir, 'rounds', String(round.n), 'synthesis.json'), data);
  const material = data.findings.filter((f) => MATERIAL.has(f.severity)).length;
  console.log(`round ${round.n}: ${material} material finding(s)`);
}

// Quiet exit code for until_bash: the latest round's reviewers and synthesis left nothing material.
function settled(outDir) {
  const file = path.join(outDir, 'synthesis.json');
  if (!fs.existsSync(file)) process.exit(1);
  const s = readJson(file);
  const round = readJson(path.join(outDir, 'round/round.json'));
  const grills = ['grill-structure', 'grill-risk'].map((n) => readJson(path.join(outDir, 'round', `${n}.json`)));
  const material = [s, ...grills].flatMap((x) => x.findings).filter((f) => MATERIAL.has(f.severity));
  if (s.round !== round.n || material.length) process.exit(1);
  console.log(`round ${round.n} settled`);
}

function saveJson(outDir, name) {
  writeJson(path.join(outDir, name), JSON.parse(stdin()));
}

const [cmd, ...args] = process.argv.slice(2);
if (cmd === 'verify') verify(...args);
else if (cmd === 'checks') checks(...args);
else if (cmd === 'commits') commits(...args);
else if (cmd === 'provenance') provenance(...args);
else if (cmd === 'untouched') untouched(...args);
else if (cmd === 'head') head(...args);
else if (cmd === 'save-review') saveReview(...args);
else if (cmd === 'approved') approved(...args);
else if (cmd === 'load-task') loadTask(args[0], args.slice(1).join(' '));
else if (cmd === 'proposal') await proposal(...args);
else if (cmd === 'save-grill') saveGrill(...args);
else if (cmd === 'save-synthesis') saveSynthesis(...args);
else if (cmd === 'settled') settled(...args);
else if (cmd === 'save-json') saveJson(...args);
else die(`unknown command ${cmd}`);
