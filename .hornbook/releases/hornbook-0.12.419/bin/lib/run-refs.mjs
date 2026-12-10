// DH-1754: hb's own run branches (refs/heads/hb/hornbook-*). An interrupted start can leave one behind: an empty or
// unreadable loose ref file makes every fetch fail with "bad object", and a launch that ends before Archon records its
// run leaves a branch no run will use. Only such refs that no worktree has checked out are removed; others are left.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { commonDir } from './cache.mjs';

const RUN = 'hb/hornbook-';
const OBJECT_ID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

// The branches the repository's worktrees have checked out, as refs/heads/... names; null when git cannot list them.
function usedBranches(repo) {
  const res = spawnSync('git', ['worktree', 'list', '--porcelain'], { cwd: repo, encoding: 'utf8', windowsHide: true });
  if (res.status !== 0) return null;
  return new Set(res.stdout.split('\n').filter((l) => l.startsWith('branch ')).map((l) => l.slice(7)));
}

// Removes a loose ref file and its reflog: git refuses to delete a ref it cannot read.
function unlinkRef(common, ref) {
  fs.rmSync(path.join(common, ref), { force: true });
  fs.rmSync(path.join(common, 'logs', ref), { force: true });
}

// Before a fetch: removes every empty or unreadable loose refs/heads/hb/hornbook-* file no worktree uses, and returns one
// line per removed ref. The usual case reads one folder and starts no process.
export function sweepRunRefs(repo) {
  const common = repo && commonDir(repo);
  if (!common) return [];
  const dir = path.join(common, 'refs/heads/hb');
  let names;
  try { names = fs.readdirSync(dir, { withFileTypes: true }); } catch { return []; }
  const broken = names.filter((e) => e.isFile() && e.name.startsWith('hornbook-') && !e.name.endsWith('.lock')).map((e) => `refs/heads/hb/${e.name}`)
    .filter((ref) => {
      let text;
      try { text = fs.readFileSync(path.join(common, ref), 'utf8').trim(); } catch { return true; }
      return !OBJECT_ID.test(text) && !text.startsWith('ref: refs/');
    });
  if (!broken.length) return [];
  const used = usedBranches(repo);
  if (!used) return [];
  return broken.filter((ref) => !used.has(ref)).map((ref) => {
    unlinkRef(common, ref);
    return `hb: removed ${ref}: an empty or unreadable run branch ref that no worktree uses, left by an interrupted run start`;
  });
}

// After a launch ended with no recorded run: removes the run branch hb named for it, when no worktree uses it. Returns the
// line to print, or null when nothing was removed.
export function dropUnrunBranch(repo, branch) {
  if (typeof branch !== 'string' || !branch.startsWith(RUN)) return null;
  const common = commonDir(repo);
  const ref = `refs/heads/${branch}`;
  if (!common || !fs.existsSync(path.join(common, ref))) return null;
  const used = usedBranches(repo);
  if (!used || used.has(ref)) return null;
  const deleted = spawnSync('git', ['update-ref', '-d', ref], { cwd: repo, encoding: 'utf8', windowsHide: true });
  if (deleted.status !== 0) unlinkRef(common, ref);
  return `hb: removed ${ref}: its launch ended before a run was recorded and no worktree uses it`;
}
