// hb bench-replay select (DH-1446): the project's accepted tasks a replay benchmark can rerun; --source landed (DH-1655)
// keeps those whose accepted change holds no test file. Read only: it reads the
// last fetched ledger through the project's task script and git history, and writes only the --out file.
import fs from 'node:fs';
import path from 'node:path';
import { taskSize } from '../components/backlog/lib/format.mjs';
import { taskScript } from './task-branch.mjs';
import { insideCheckout } from './bench.mjs';
import { selectTasks } from './bench-stats.mjs';
import { git } from './util.mjs';

export const SIZE_CLASSES = ['S', 'M', 'L', 'XL'];
const TEST_DIR = /(?:^|\/)(?:test|tests|__tests__)\//;
const TEST_NAME = /(?:^|\/)(?:[^/]*\.test\.[^/]+|[^/]*_test\.[^/]+|test_[^/]*)$/;
export const isTestFile = (file) => TEST_DIR.test(file) || TEST_NAME.test(file);
export const kindOf = (files) => (files.every((f) => f.endsWith('.md') || f.startsWith('docs/')) ? 'docs' : 'code');

// One task script process per call: each read prints what it would print alone. Exported for bench-replay run.
export function reads(project, list) {
  const { results } = taskScript(project, ['reads', '--json', '--no-fetch', ...list.flatMap((args) => ['--', ...args, '--json'])]);
  return results.map((r, i) => {
    if (r.status !== 0) throw new Error(`task ${list[i].join(' ')}: ${r.stderr.trim() || `exited ${r.status}`}`);
    return JSON.parse(r.stdout);
  });
}

// The files changed from the claim baseline to the landing's integrated commit; null when git cannot read them.
function changedFiles(project, baseline, accepted) {
  const res = git(project, 'diff', '--name-only', '-z', baseline, accepted);
  return res.ok ? res.stdout.split('\0').filter(Boolean) : null;
}

export function parseClasses(text = 'M,L') {
  const classes = [...new Set(String(text).split(',').map((c) => c.trim().toUpperCase()))];
  if (!classes.length || classes.some((c) => !SIZE_CLASSES.includes(c))) throw new Error(`--classes takes a comma-separated list of ${SIZE_CLASSES.join(', ')}, not "${text}"`);
  return classes;
}

export const SOURCES = ['tests', 'landed'];

export function selectReplaySet(project, { classes: classText, limit: limitText, seed, source = 'tests', out } = {}) {
  if (!out) throw new Error('bench-replay select needs --out <file>');
  if (!SOURCES.includes(source)) throw new Error(`--source takes ${SOURCES.join(' or ')}, not "${source}"`);
  const classes = parseClasses(classText);
  if (limitText !== undefined && !/^[1-9]\d*$/.test(limitText)) throw new Error(`--limit needs a positive whole number, not "${limitText}"`);
  if (seed !== undefined && !seed) throw new Error('--seed needs nonempty text');
  const file = path.resolve(out);
  const tree = insideCheckout(path.dirname(file));
  if (tree) throw new Error(`bench-replay select: ${file} is inside the git work tree ${tree}; --out must be outside every git work tree`);

  const [list, { history }] = reads(project, [['list'], ['history']]);
  const done = new Set(list.tasks.filter((t) => t.stage === 'DONE').map((t) => t.id));
  const acceptedAt = new Map();
  const landed = new Set();
  for (const r of history) {
    if (!done.has(r.task)) continue;
    if (r.type === 'landing') landed.add(r.task);
    if (r.type === 'owner-decision' && r.outcome === 'accept' && !(acceptedAt.get(r.task) > r.at)) acceptedAt.set(r.task, r.at);
  }
  const shown = landed.size ? reads(project, [...landed].map((id) => ['show', id])) : [];
  const skipped = [];
  const eligible = [];
  for (const t of shown) {
    const baseline = t.derived?.claim?.baseline;
    if (t.derived?.stage !== 'DONE' || !t.landings?.length) continue;
    if (!baseline) { skipped.push({ id: t.id, reason: 'no claim baseline' }); continue; }
    const size = taskSize({ ...t, title: t.meta.title }).class;
    if (!classes.includes(size)) continue;
    // Every counted landing of the accepted verify names the same integrated commit, so the first one answers.
    let accepted;
    try { accepted = JSON.parse(git(project, 'show', `${t.ledger}:${t.landings[0].receipt}`).stdout).integrated; } catch { /* reported below */ }
    if (!/^[0-9a-f]{40}$/.test(accepted ?? '')) { skipped.push({ id: t.id, reason: `landing receipt ${t.landings[0].receipt} is unreadable` }); continue; }
    const files = changedFiles(project, baseline, accepted);
    if (!files) { skipped.push({ id: t.id, reason: `git cannot diff ${baseline.slice(0, 12)}..${accepted.slice(0, 12)}` }); continue; }
    const tests = files.filter(isTestFile);
    if (!tests.length && source === 'tests') continue;
    eligible.push({ id: t.id, title: t.meta.title, baseline, accepted, acceptedAt: acceptedAt.get(t.id) ?? null, tests, size, kind: kindOf(files) });
  }
  // Newest acceptance first; a seeded --limit below the eligible count picks a repeatable subset in that order.
  eligible.sort((a, b) => (b.acceptedAt ?? '').localeCompare(a.acceptedAt ?? '') || a.id.localeCompare(b.id));
  const limit = limitText === undefined ? null : Number(limitText);
  let tasks = eligible;
  if (limit !== null && limit < eligible.length) {
    const chosen = seed === undefined ? null : new Set(selectTasks(eligible.map((t) => t.id), limit, seed));
    tasks = chosen ? eligible.filter((t) => chosen.has(t.id)) : eligible.slice(0, limit);
  }
  const set = { ledger: list.ledger, source, classes, limit, seed: seed ?? null, eligible: eligible.length, tasks, skipped };
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(set, null, 2)}\n`);
  return { ...set, out: file };
}

export const replaySetText = (set) => [
  ...set.tasks.map((t) => `${t.id} ${t.size} ${t.kind} ${t.tests.length} test file${t.tests.length === 1 ? '' : 's'}: ${t.title}`),
  ...set.skipped.map((s) => `skipped ${s.id}: ${s.reason}`),
  `${set.tasks.length} of ${set.eligible} eligible task${set.eligible === 1 ? '' : 's'} (classes ${set.classes.join(',')}); wrote ${set.out}`,
].join('\n');
