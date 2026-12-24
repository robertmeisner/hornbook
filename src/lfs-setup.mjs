// DH-1560: the newest recorded check setup and its doctor line. Only a run's top-level check-setup.json is read, never a
// post-fix round's, and its lfs field is the LFS content in the worktree after setup, never a download size.
import path from 'node:path';
import { git, readJson, run } from './util.mjs';

// DH-2912: a release whose project lists the files its checks read (lfs.needs) fills them with this script, then runs the
// project's own checkSetup, whose words follow `setup`.
export const LFS_NEEDS = '.archon/workflows/hornbook/.shared/lfs-needs.mjs';
export const needsSetup = (own = []) => ['node', LFS_NEEDS, 'setup', ...own];
// Whether a release's setup holds a command the project set itself.
export const ownSetup = (setup) => !!setup && !(setup.length === 3 && needsSetup().every((word, i) => setup[i] === word));

// From runs.jsonl lines (oldest first), the newest run whose artifacts hold a readable check-setup.json, else null.
export function lastCheckSetup(lines) {
  for (const line of [...lines].reverse()) {
    if (typeof line?.artifacts !== 'string') continue;
    let record;
    try { record = readJson(path.join(line.artifacts, 'check-setup.json'), null); } catch { continue; }
    if (!record || typeof record !== 'object') continue;
    const { durationMs, exitCode, timedOut, lfs } = record;
    return { run: line.run, workflow: line.workflow, ...(line.release && { release: line.release }), durationMs, exitCode, timedOut, lfs };
  }
  return null;
}

const POINTER = /^([0-9a-f]+) blob \d+\nversion https:\/\/git-lfs\.github\.com\/spec\/v1\n(?:(?:ext-|oid )[^\n]*\n)*size (\d+)$/gm;

// The project's Git LFS files in the index and the bytes their pointers name (DH-2722); null, after this one Git command,
// without such a file. A file committed without a pointer can be large: its blob is not read, and it is not in the bytes.
export function lfsTotal(project) {
  const entries = git(project, 'ls-files', '-s', '-z', '--', ':(attr:filter=lfs)').stdout.split('\0').filter(Boolean);
  const oids = new Map(entries.map((e) => [e.slice(e.indexOf('\t') + 1), e.split(' ')[1]]));
  if (!oids.size) return null;
  const read = (mode, list) => run('git', ['cat-file', mode], { cwd: project, input: `${list.join('\n')}\n`, allowFail: true }).stdout;
  const small = [...read('--batch-check', [...new Set(oids.values())]).matchAll(/^(\S+) blob (\d+)$/gm)].filter((m) => Number(m[2]) < 1024).map((m) => m[1]);
  const sizes = small.length ? new Map([...read('--batch', small).matchAll(POINTER)].map((m) => [m[1], Number(m[2])])) : new Map();
  return { files: oids.size, bytes: [...oids.values()].reduce((sum, oid) => sum + (sizes.get(oid) ?? 0), 0) };
}

// Decimal units with one decimal; null below 1000 bytes.
export const size = (bytes) => {
  for (const [unit, n] of [['GB', 1e9], ['MB', 1e6], ['kB', 1e3]]) if (bytes >= n) return `${(bytes / n).toFixed(1)} ${unit}`;
  return null;
};

// `from` is the setting that names the files the checks read.
export function checkSetupLine(setup, everyFile = false, from = 'checkSetup') {
  if (!setup) return 'lfs check setup: unknown; no recorded run has a check setup record';
  const head = `lfs check setup: run ${setup.run} (${setup.workflow})`;
  const s = Number.isFinite(setup.durationMs) ? `${Math.round(setup.durationMs / 1000)} s` : 'an unknown time';
  if (setup.timedOut) return `${head} timed out after ${s}; LFS content in its worktree unknown`;
  if (setup.exitCode !== 0) return `${head} failed (exit ${setup.exitCode}) after ${s}; LFS content in its worktree unknown`;
  const bytes = setup.lfs?.bytes;
  if (!Number.isFinite(bytes)) return `${head} took ${s}; LFS content in its worktree unknown (not recorded)`;
  const shown = size(bytes);
  return `${head} took ${s}; ${bytes} bytes${shown ? ` (${shown})` : ''} of LFS content in its worktree${everyFile ? `; that is every LFS file: name in ${from} only those a check reads` : ''}`;
}
