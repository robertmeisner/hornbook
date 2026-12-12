#!/usr/bin/env node
// hornbook-judge's scripts (DH-1974). `gather <artifacts> <message>` reads the accepted task the message names through the
// task script and writes evidence.json: its acceptance criteria that name no test file (criterion-tests.mjs, the rule hb
// deliver uses) and the change that landed for it, from the claim baseline to the integrated commit of its first landing
// receipt. It stops with a named reason when the task is not accepted, has no such criterion or no readable landing.
// `check <artifacts>` is the final gate on answer.json: one verdict word and nonempty evidence for every criterion.
// Both only read the ledger and git, and write nothing but their one file in <artifacts>.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { criterionTests } from './criterion-tests.mjs';
import { statePath } from './names.mjs';

export const VERDICTS = ['met', 'partly met', 'not met'];
const SHA = /^[0-9a-f]{40}$/;

const run = (cwd, cmd, args, env) => spawnSync(cmd, args, { cwd, encoding: 'utf8', windowsHide: true, maxBuffer: 64 * 1024 * 1024, env: { ...process.env, ...env } });
const git = (cwd, ...args) => run(cwd, 'git', ['--no-optional-locks', ...args]);

export function gather(outDir, message, { cwd = process.cwd() } = {}) {
  const id = String(message ?? '').trim().split(/\s+/)[0];
  if (!id) throw new Error('the message must start with the task id');
  // HB_FETCH_WINDOW=0: read the ledger as the remote holds it now, as gate.mjs does on a forced read.
  const shown = run(cwd, process.execPath, [statePath(cwd, 'bin/task.mjs'), 'show', id, '--json'], { HB_FETCH_WINDOW: '0' });
  if (shown.status !== 0) throw new Error(`cannot read ${id}: ${(shown.stderr || '').trim() || `the task script exited ${shown.status}`}`);
  const t = JSON.parse(shown.stdout);
  if (t.derived?.stage !== 'DONE') throw new Error(`${id} is not accepted (stage ${t.derived?.stage ?? 'unknown'}); the judge reads only accepted tasks`);
  const criteria = (t.sections?.acceptance ?? []).map((c, i) => ({ n: i + 1, text: c?.text ?? '' })).filter((c) => !criterionTests(c.text).length);
  if (!criteria.length) throw new Error(`${id} has no acceptance criterion without a named test file; nothing to judge`);
  const landing = t.landings?.[0]?.receipt;
  if (!landing) throw new Error(`${id} has no landing receipt, so the change that landed for it cannot be read`);
  const baseline = t.derived?.claim?.baseline;
  if (!SHA.test(baseline ?? '')) throw new Error(`${id} has no claim baseline, so the change that landed for it cannot be read`);
  // Every counted landing of the accepted verify names the same integrated commit, so the first one answers.
  let integrated;
  const receipt = git(cwd, 'show', `${t.ledger}:${landing}`);
  try { integrated = JSON.parse(receipt.stdout).integrated; } catch { /* named below */ }
  if (receipt.status !== 0 || !SHA.test(integrated ?? '')) throw new Error(`${id}'s landing receipt ${landing} is unreadable or names no integrated commit`);
  const diff = git(cwd, 'diff', '--name-only', '-z', baseline, integrated);
  if (diff.status !== 0) throw new Error(`git cannot read ${id}'s landed change ${baseline.slice(0, 12)}..${integrated.slice(0, 12)}: ${diff.stderr.trim()}`);
  const evidence = {
    task: id, title: t.meta?.title ?? '', version: t.version, ledger: t.ledger, description: t.sections?.description ?? '',
    baseline, integrated, files: diff.stdout.split('\0').filter(Boolean), criteria,
  };
  fs.writeFileSync(path.join(outDir, 'evidence.json'), `${JSON.stringify(evidence, null, 2)}\n`);
  return evidence;
}

// The problems of answer.json against evidence.json; empty when every criterion has one answer, a verdict word and evidence.
export function answerProblems(evidence, answer) {
  if (!Array.isArray(answer?.answers)) return ['answer.json holds no answers list'];
  const want = new Set(evidence.criteria.map((c) => c.n));
  const seen = new Set();
  const problems = [];
  for (const a of answer.answers) {
    const n = a?.criterion;
    if (!want.has(n)) { problems.push(`criterion ${JSON.stringify(n)} is not one the judge was given`); continue; }
    if (seen.has(n)) problems.push(`criterion #${n} is answered twice`);
    seen.add(n);
    if (!VERDICTS.includes(a.verdict)) problems.push(`criterion #${n}: verdict ${JSON.stringify(a.verdict)} is not one of ${VERDICTS.join(', ')}`);
    if (typeof a.evidence !== 'string' || !a.evidence.trim()) problems.push(`criterion #${n} gives no evidence`);
  }
  for (const n of want) if (!seen.has(n)) problems.push(`criterion #${n} has no answer`);
  return problems;
}

export function check(outDir) {
  const read = (name) => {
    try { return JSON.parse(fs.readFileSync(path.join(outDir, name), 'utf8')); } catch (e) { throw new Error(`${name} cannot be read: ${e.message}`); }
  };
  const problems = answerProblems(read('evidence.json'), read('answer.json'));
  if (problems.length) throw new Error(problems.join('; '));
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const [cmd, outDir, message] = process.argv.slice(2);
  try {
    if (cmd === 'gather' && outDir) {
      const e = gather(outDir, message);
      console.log(`evidence.json: ${e.task}, ${e.criteria.length} criteria to judge, ${e.files.length} files changed ${e.baseline.slice(0, 12)}..${e.integrated.slice(0, 12)}`);
    } else if (cmd === 'check' && outDir) {
      check(outDir);
      console.log('answer.json: every criterion has a verdict and evidence');
    } else throw new Error('usage: judge-evidence.mjs gather <artifacts dir> <message> | check <artifacts dir>');
  } catch (e) {
    console.error(`judge-evidence: ${e.message}`);
    process.exit(1);
  }
}
