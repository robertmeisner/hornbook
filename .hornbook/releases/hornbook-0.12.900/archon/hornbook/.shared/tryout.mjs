#!/usr/bin/env node
// hornbook-tryout's scripts (DH-3069). Its model steps use a reviewed change as its users do; these scripts hand them the
// change and keep the answers. Every command takes the run's artifacts folder and writes only there:
//   load <artifacts> <message>  change.json: the reviewed change of the task the message names, its base and its aim
//   viewpoints <artifacts>      checks the 2 or 3 chosen points of view; prints two or three
//   collect <artifacts>         findings.json from the searchers' saved answers; prints findings or none
//   save <artifacts>            proposal.json: the faults the refuter confirmed, and every other finding with its reason
//   check <artifacts>           the final gate: a complete proposal.json and a checkout the run left as it was
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { statePath } from './names.mjs';
import { ownBase } from './test-changes.mjs';

const SHA = /^[0-9a-f]{40}$/;
const SEVERITIES = ['blocker', 'should'];
const run = (cwd, cmd, args, env) => spawnSync(cmd, args, { cwd, encoding: 'utf8', windowsHide: true, maxBuffer: 64 * 1024 * 1024, env: { ...process.env, ...env } });
const git = (cwd, ...args) => {
  const res = run(cwd, 'git', ['--no-optional-locks', ...args]);
  if (res.status !== 0) throw new Error(`git ${args[0]} failed: ${(res.stderr || '').trim()}`);
  return res.stdout;
};
const said = (value) => typeof value === 'string' && value.trim() !== '';
const read = (dir, name) => {
  try { return JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8')); } catch (e) { throw new Error(`${name} cannot be read: ${e.message}`); }
};
const write = (dir, name, value) => fs.writeFileSync(path.join(dir, name), `${JSON.stringify(value, null, 2)}\n`);

// HB_FETCH_WINDOW=0: read the ledger as the remote holds it now, as gate.mjs does on a forced read.
function ledger(cwd, verb, id) {
  const res = run(cwd, process.execPath, [statePath(cwd, 'bin/task.mjs'), verb, id, '--json'], { HB_FETCH_WINDOW: '0' });
  if (res.status !== 0) throw new Error(`cannot read ${id}: ${(res.stderr || '').trim() || `the task script exited ${res.status}`}`);
  return JSON.parse(res.stdout);
}

// The commit the task's own change begins at, by the ledger's rule (ownBase in state.mjs). The claim baseline is not it:
// a branch that merged the integration branch since then also holds what other tasks landed. A landed change is compared
// with the branch as its verify found it, since the branch may now hold the reviewed head itself.
function changeBase(cwd, id, t) {
  const { ledger: tip, history } = t.derived.stage === 'ACCEPTANCE' ? ledger(cwd, 'history', id) : {};
  const verify = history?.findLast((r) => r.type === 'verify');
  const integration = verify ? JSON.parse(git(cwd, 'show', `${tip}:${verify.receipt}`)).range.base : integrationTip(cwd, t);
  const shared = git(cwd, 'merge-base', integration, t.derived.reviewedHead).trim();
  return ownBase((...args) => run(cwd, 'git', args), shared, t.derived.startedOn?.commit);
}

// The task's integration branch as the remote holds it now. On a private route the ledger read has just fetched it. From
// origin that read brings it too, but keeps the old tip where the ref cannot move, so it is asked for by name here.
// FETCH_HEAD belongs to this worktree, so no other run's fetch is met.
function integrationTip(cwd, t) {
  const branch = t.liveIntegration || t.meta?.integration || 'main';
  if (process.env.HB_WORKFLOW_REFS) return `${process.env.HB_WORKFLOW_REFS}/${branch}`;
  git(cwd, 'fetch', '-q', '--no-tags', '--refmap=', 'origin', `refs/heads/${branch}`);
  return 'FETCH_HEAD';
}

export function load(dir, message, { cwd = process.cwd() } = {}) {
  const id = String(message ?? '').trim().split(/\s+/)[0];
  if (!id) throw new Error('the message must start with the task id');
  const t = ledger(cwd, 'show', id);
  const { stage, reviewedHead: head } = t.derived ?? {};
  if (!['VERIFY', 'ACCEPTANCE'].includes(stage)) throw new Error(`${id} is at ${stage ?? 'no known stage'}; a tryout needs a reviewed change at VERIFY or ACCEPTANCE`);
  if (!SHA.test(head ?? '')) throw new Error(`${id} has no recorded review that names its change`);
  const base = changeBase(cwd, id, t);
  const files = git(cwd, 'diff', '--name-only', '-z', base, head).split('\0').filter(Boolean);
  if (!files.length) throw new Error(`the reviewed change of ${id} touches no file that its integration branch lacks; if it has just landed, start the tryout again once hb has recorded the landing`);
  const change = {
    task: id, title: t.meta?.title ?? '', version: t.version, base, head, files,
    description: t.sections?.description ?? '', acceptance: (t.sections?.acceptance ?? []).map((c) => c?.text ?? ''),
  };
  write(dir, 'change.json', change);
  for (const sub of ['searches', 'repairs']) fs.mkdirSync(path.join(dir, sub), { recursive: true });
  return change;
}

export function viewpoints(dir) {
  const { viewpoints: list } = read(dir, 'viewpoints.json');
  if (!Array.isArray(list) || ![2, 3].includes(list.length) || !list.every((v) => said(v?.name) && said(v?.task))) {
    throw new Error('a tryout works from 2 or 3 points of view, each with a name and what to do from it');
  }
  return list.length === 3 ? 'three' : 'two';
}

// A searcher that failed has no saved answer. It is named as unfinished: its silence is not a clean result.
export function collect(dir) {
  const findings = [];
  const searchers = read(dir, 'viewpoints.json').viewpoints.map(({ name }, i) => {
    let answer;
    try { answer = read(dir, `searches/${i + 1}.json`); } catch { return { viewpoint: name, finished: false }; }
    if (!Array.isArray(answer?.findings)) return { viewpoint: name, finished: false };
    answer.findings.forEach((f, n) => findings.push({ id: `${i + 1}-${n + 1}`, viewpoint: name, ...f }));
    return { viewpoint: name, finished: true, used: answer.used ?? '' };
  });
  if (!searchers.some((s) => s.finished)) throw new Error('no searcher finished, so this tryout says nothing about the change');
  write(dir, 'findings.json', { searchers, findings });
  return findings.length ? 'findings' : 'none';
}

// The hash of the patch a tried repair left, or null when there is no such file.
function patchHash(dir, patch) {
  const file = path.join(dir, patch);
  try {
    const stat = fs.lstatSync(file);
    return stat.isFile() && stat.size ? createHash('sha256').update(fs.readFileSync(file)).digest('hex') : null;
  } catch { return null; }
}

function repairOf(dir, id, repair) {
  if (!repair?.tried) return { none: said(repair?.note) ? repair.note : 'the refuter did not say why' };
  const patch = `repairs/${id}.patch`;
  const sha256 = patchHash(dir, patch);
  return sha256 ? { patch, sha256, note: repair.note ?? '' } : { none: `the refuter says it tried one but left no patch: ${repair.note ?? ''}` };
}

// The parts a listed fault lacks, by name. Whoever repairs it needs each of them.
const partsMissing = (f) => [
  !said(f?.title) && 'title', !(Array.isArray(f?.steps) && f.steps.length && f.steps.every(said)) && 'steps',
  !said(f?.expected) && 'expected', !said(f?.happened) && 'happened', !SEVERITIES.includes(f?.severity) && 'severity',
  !['seen', 'read'].includes(f?.seen) && 'seen', !['yes', 'no', 'unknown'].includes(f?.inBase) && 'inBase',
  f?.inBase === 'unknown' && !said(f.baseNote) && 'baseNote',
].filter(Boolean);

const countsOf = ({ searchers, findings }, faults, leftOut) => ({
  found: findings.length, listed: faults.length,
  ...Object.fromEntries(['refuted', 'unanswered', 'incomplete'].map((why) => [why, leftOut.filter((l) => l.why === why).length])),
  searchers: searchers.length, unfinished: searchers.filter((s) => !s.finished).length,
});

export function save(dir) {
  const collected = read(dir, 'findings.json');
  let answers = [];
  try { answers = read(dir, 'refutation.json').answers ?? []; } catch { /* the refuter failed or had nothing to do */ }
  const faults = [], leftOut = [];
  for (const { id, viewpoint, title } of collected.findings) {
    const own = answers.filter((a) => a?.finding === id);
    const leave = (why, reason) => leftOut.push({ id, viewpoint, title, why, reason });
    if (own.length !== 1) { leave('unanswered', own.length ? 'the refuter answered it more than once' : 'the refuter gave no answer'); continue; }
    const [{ verdict, reason, severity, steps, expected, happened, seen, inBase, baseNote, repair }] = own;
    if (verdict !== 'confirmed') { leave('refuted', said(reason) ? reason : 'the refuter gave no reason'); continue; }
    const fault = { id, viewpoint, title, severity, steps, expected, happened, seen, inBase, baseNote, reason, repair: repairOf(dir, id, repair) };
    const missing = partsMissing(fault);
    if (missing.length) leave('incomplete', `the refuter confirmed it without its ${missing.join(', ')}`);
    else faults.push(fault);
  }
  faults.sort((a, b) => SEVERITIES.indexOf(a.severity) - SEVERITIES.indexOf(b.severity));
  const { task, title, version, base, head } = read(dir, 'change.json');
  const proposal = {
    run: read(dir, 'provenance.json').run, task, title, version, base, head,
    counts: countsOf(collected, faults, leftOut), faults, leftOut, searchers: collected.searchers,
  };
  write(dir, 'proposal.json', proposal);
  return proposal;
}

export function proposalProblems(dir) {
  const collected = read(dir, 'findings.json');
  const { faults, leftOut, counts } = read(dir, 'proposal.json');
  if (!Array.isArray(faults) || !Array.isArray(leftOut)) return ['proposal.json holds no list of faults or of findings left out'];
  const problems = [];
  for (const f of faults) {
    const missing = partsMissing(f);
    const { patch, sha256, none } = f?.repair ?? {};
    if (!(said(none) || (patch === `repairs/${f?.id}.patch` && said(sha256) && patchHash(dir, patch) === sha256))) missing.push('repair');
    if (missing.length) problems.push(`fault ${f?.id} lacks ${missing.join(', ')}`);
  }
  for (const l of leftOut) if (!said(l?.reason)) problems.push(`finding ${l?.id} is left out without a reason`);
  const listed = [...faults, ...leftOut].map((f) => f?.id);
  for (const { id } of collected.findings) if (!listed.includes(id)) problems.push(`finding ${id} is missing`);
  if (JSON.stringify(counts) !== JSON.stringify(countsOf(collected, faults, leftOut)) || listed.length !== collected.findings.length) problems.push('the counts do not match the findings');
  return problems;
}

export function check(dir, { cwd = process.cwd() } = {}) {
  const { baseline } = read(dir, 'provenance.json');
  const dirty = git(cwd, 'status', '--porcelain').trim();
  const moved = git(cwd, 'rev-parse', 'HEAD').trim() !== baseline;
  if (dirty || moved) throw new Error(`this run changed the project, which a tryout may only read:\n${[moved && `the checkout is at another commit than ${baseline}`, dirty].filter(Boolean).join('\n')}`);
  const problems = proposalProblems(dir);
  if (problems.length) throw new Error(problems.join('; '));
}

// Node gives import.meta.url with symlinks resolved, so the script path is compared resolved too.
const isMain = () => { try { return pathToFileURL(fs.realpathSync(process.argv[1])).href === import.meta.url; } catch { return false; } };
if (isMain()) {
  const [cmd, dir, message] = process.argv.slice(2);
  try {
    if (!dir) throw new Error('usage: tryout.mjs load <artifacts dir> <message> | viewpoints | collect | save | check <artifacts dir>');
    if (cmd === 'load') {
      const c = load(dir, message);
      console.log(`change.json: ${c.task}, ${c.files.length} files changed ${c.base.slice(0, 12)}..${c.head.slice(0, 12)}`);
    } else if (cmd === 'viewpoints') console.log(viewpoints(dir));
    else if (cmd === 'collect') console.log(collect(dir));
    else if (cmd === 'save') console.log(`proposal.json: ${JSON.stringify(save(dir).counts)}`);
    else if (cmd === 'check') {
      check(dir);
      console.log('proposal.json is complete and the project is as it was');
    } else throw new Error(`unknown command ${cmd}`);
  } catch (e) {
    console.error(`tryout: ${e.message}`);
    process.exit(1);
  }
}
