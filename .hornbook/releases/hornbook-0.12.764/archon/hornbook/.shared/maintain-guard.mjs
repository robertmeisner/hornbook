#!/usr/bin/env node
// maintain-guard (DH-1674): the safety check of hornbook-maintain (DH-1668). It measures every draft maintenance proposal
// again and keeps it only when the proofs of its kind pass; it applies, deletes and ends nothing, and the only file it
// writes is proposals.json. Every command it runs only reads (git with GIT_OPTIONAL_LOCKS=0, so git status writes no index).
//
//   node maintain-guard.mjs guard <artifacts>   reads draft-proposals.json and evidence.json, writes proposals.json
//   node maintain-guard.mjs check <artifacts>   exits 1, naming the entry and field, when proposals.json is malformed
//
// <artifacts>/draft-proposals.json (written by the report node, DH-1677): { "proposals": [ { kind, target, apply, reason?,
//   bytes? } ] } or a bare array. kind: a path kind (worktrees, checkTemp, agentTemp, gitTemp, releases, runRecords; any
//   unknown kind is a path kind too), `process` or a ledger kind (`claim`, `optimisation`, `overlap`). target: an absolute
//   path (a relative one is resolved against the project), a pid, or a ledger id. apply: the command the coordinator runs.
//   Any `tier` or `batch` the draft writes is ignored: the guard sets both from the kind.
// <artifacts>/evidence.json (DH-1675, DH-1676), the fields read here:
//   roots: { project, state, archonWorkspace }  absolute paths, or project and workspace at the top level as
//     maintain-evidence.mjs writes them; without project the git top level of the working folder is
//     used, without state the project's .hornbook (or .harness) folder, without archonWorkspace none.
//   processes: [ { pid, startTime } ]  startTime is field 22 of /proc/<pid>/stat (clock ticks since boot), number or text.
//   claims, optimisation, overlaps: [ { id } ]  the id a ledger proposal's target names; an overlap without id may give
//     tasks: [a, b], matched as "a+b".
// <artifacts>/proposals.json: { kept: [ { kind, tier, batch, target, apply, reason, bytes?, proofs: { <name>: { ok, detail } } } ],
//   dropped: [ { kind, target, reason, detail } ] }, where a dropped reason is the first failing proof, `gone` or `malformed`.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { STATE_DIRS } from './names.mjs';

export const TIERS = ['lossless', 'regenerable', 'orphan', 'judgment'];
// Cost if wrong: lossless loses nothing, regenerable is rebuilt by hb, orphan is a finished leftover nobody reads again,
// judgment needs a person. An unknown kind is judgment.
export const KIND_TIER = {
  gitTemp: 'lossless', checkTemp: 'regenerable', releases: 'regenerable', agentTemp: 'orphan', worktrees: 'orphan',
  runRecords: 'judgment', process: 'judgment', claim: 'judgment', optimisation: 'judgment', overlap: 'judgment',
};
const LEDGER = { claim: 'claims', optimisation: 'optimisation', overlap: 'overlaps' };
export const PATH_PROOFS = ['attribution', 'quiet', 'idle', 'git-safe', 'unprotected'];
export const tierOf = (kind) => KIND_TIER[kind] ?? 'judgment';
const isPathKind = (kind) => kind !== 'process' && !LEDGER[kind];

const HOUR = 3600000;
const GIT_TEMP = /^tmp_(pack|obj|idx)_/;
const inside = (p, root) => p === root || p.startsWith(root.endsWith(path.sep) ? root : root + path.sep);
const real = (p) => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };
// The target's own place: its folder resolved, its last name kept, so a symlink target is judged where the link lies.
const placeOf = (p) => path.join(real(path.dirname(p)), path.basename(p));
// Claude Code names a session temp folder by its working folder with every other character than a letter or digit as '-'.
export const slug = (p) => p.replace(/[^a-zA-Z0-9]/g, '-');
const ok = (detail) => ({ ok: true, detail });
const fail = (detail) => ({ ok: false, detail });

function git(cwd, args) {
  return spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true, env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' } });
}

// The folders a path target may lie in. Read once per guard run.
export function rootsOf(evidence, cwd = process.cwd()) {
  // maintain-evidence.mjs writes the project and the Archon workspace at the top level; roots, when given, wins.
  const r = { project: evidence?.project ?? undefined, archonWorkspace: evidence?.workspace ?? undefined, ...evidence?.roots };
  const project = r.project ?? git(cwd, ['rev-parse', '--show-toplevel']).stdout.trim();
  if (!project) throw new Error('maintain-guard: no project folder: evidence.json names no roots.project and the working folder is not a git checkout');
  const state = r.state ?? STATE_DIRS.map((n) => path.join(project, n)).find((p) => fs.existsSync(p));
  const list = git(project, ['worktree', 'list', '--porcelain']);
  const worktrees = list.status === 0 ? list.stdout.split('\n').filter((l) => l.startsWith('worktree ')).map((l) => real(l.slice(9))) : [];
  return {
    project: real(project), state: state ? real(state) : null, archonWorkspace: r.archonWorkspace ? real(r.archonWorkspace) : null,
    worktrees, claudeTemp: path.join(real(os.tmpdir()), `claude-${process.getuid?.() ?? 0}`),
  };
}

function attribution(target, roots) {
  const own = [roots.project, roots.state, roots.archonWorkspace].filter(Boolean);
  // A root itself is never a leftover; a linked worktree is, so the main checkout is the only worktree refused here.
  if (own.includes(target)) return fail(`is the root ${target} itself`);
  for (const root of [...own, ...roots.worktrees]) if (inside(target, root)) return ok(`inside ${root}`);
  if (inside(target, roots.claudeTemp) && target !== roots.claudeTemp) {
    const session = path.relative(roots.claudeTemp, target).split(path.sep)[0];
    const named = [roots.project, roots.state, ...roots.worktrees].filter(Boolean).some((r) => session === slug(r))
      || (roots.archonWorkspace && session.startsWith(`${slug(roots.archonWorkspace)}-`));
    if (named) return ok(`Claude Code session folder ${session}`);
  }
  return fail('outside the project, its state folder, its Archon workspace, its worktrees and their session temp folders');
}

// One walk of the target, symlinks not followed: newest change against its window, bytes, any .hb-keep inside, and every
// checkout below the target (a folder holding a .git folder or file), which git-safe judges as well.
function walk(target, now) {
  const out = { bytes: 0, recent: null, keep: null, checkouts: [] };
  const visit = (p) => {
    let st;
    try { st = fs.lstatSync(p); } catch { return; }
    if (st.isFile()) out.bytes += st.size;
    const window = GIT_TEMP.test(path.basename(p)) ? HOUR : 24 * HOUR;
    if (!out.recent && now - st.mtimeMs < window) out.recent = p;
    if (path.basename(p) === '.hb-keep') out.keep ??= p;
    if (path.basename(p) === '.git' && path.dirname(p) !== target) out.checkouts.push(path.dirname(p));
    if (!st.isDirectory()) return;
    let names;
    try { names = fs.readdirSync(p); } catch { out.recent ??= `${p} (unreadable)`; return; }
    for (const name of names) visit(path.join(p, name));
  };
  visit(target);
  return out;
}

function idle(target, procFolder) {
  try {
    const pids = fs.readdirSync(procFolder).filter((n) => /^\d+$/.test(n));
    if (!pids.length) return fail(`treated as in use because no processes are visible in ${procFolder}`);
    for (const pid of pids) {
      const dir = path.join(procFolder, pid);
      const fds = path.join(dir, 'fd');
      for (const link of [path.join(dir, 'cwd'), ...fs.readdirSync(fds).map((fd) => path.join(fds, fd))]) {
        let held;
        try { held = fs.readlinkSync(link).replace(/ \(deleted\)$/, ''); }
        catch (error) {
          // Listing our own descriptors opens and closes one before we can read it.
          if (pid === String(process.pid) && path.dirname(link) === fds && error.code === 'ENOENT') continue;
          throw error;
        }
        if (inside(held, target)) return fail(`process ${pid} holds ${held}`);
      }
    }
    return ok('no process holds a working folder or open file inside');
  } catch (error) {
    return fail(`treated as in use because process inspection failed at ${error.path} (${error.code})`);
  }
}

// A checkout that would go as a whole: nothing untracked or changed, and no commit on no remote-tracking branch. A linked
// worktree loses only its HEAD; a repository loses every ref it holds.
function checkoutSafe(top) {
  const status = git(top, ['status', '--porcelain', '--untracked-files=all']);
  if (status.status !== 0) return fail(`git status: ${status.stderr.trim()}`);
  const changed = status.stdout.split('\n').filter(Boolean);
  if (changed.length) return fail(`${changed.length} untracked or changed file(s), first: ${changed[0]}`);
  const lost = git(top, ['rev-list', '-n', '1', fs.statSync(path.join(top, '.git')).isFile() ? 'HEAD' : '--all', '--not', '--remotes']);
  if (lost.status !== 0) return fail(`git rev-list: ${lost.stderr.trim()}`);
  return lost.stdout.trim() ? fail(`commit ${lost.stdout.trim()} is on no remote-tracking branch`) : ok('clean, and every commit is on a remote-tracking branch');
}

function gitSafe(target, isDir, checkouts) {
  for (const top of checkouts) {
    const r = checkoutSafe(top);
    if (!r.ok) return fail(`checkout ${top} inside: ${r.detail}`);
  }
  const nested = checkouts.length ? `; ${checkouts.length} checkout(s) inside are clean and pushed` : '';
  const own = enclosingSafe(target, isDir);
  return own.ok ? ok(own.detail + nested) : own;
}

// The checkout the target lies in, if any: every file in the target tracked and unchanged or ignored; a target that is
// the checkout or repository itself is judged as a whole.
function enclosingSafe(target, isDir) {
  const dir = isDir ? target : path.dirname(target);
  const where = git(dir, ['rev-parse', '--is-inside-git-dir', '--is-inside-work-tree', '--absolute-git-dir']);
  if (where.status !== 0) return /not a git repository/.test(where.stderr) ? ok('not in a git checkout') : fail(`git rev-parse: ${where.stderr.trim()}`);
  const [inGitDir, inWorkTree, gitDir] = where.stdout.trim().split('\n');
  const repoTarget = inGitDir === 'true' && real(gitDir) === target;
  if (inWorkTree === 'true') {
    const top = real(git(dir, ['rev-parse', '--show-toplevel']).stdout.trim());
    if (top === target) return checkoutSafe(top);
    const status = git(top, ['status', '--porcelain', '--untracked-files=all', '--', path.relative(top, target)]);
    if (status.status !== 0) return fail(`git status: ${status.stderr.trim()}`);
    const changed = status.stdout.split('\n').filter(Boolean);
    if (changed.length) return fail(`${changed.length} untracked or changed file(s), first: ${changed[0]}`);
    return ok('every file tracked and unchanged, or ignored');
  }
  if (!repoTarget) return ok('inside a git folder');
  // A bare repository target: every ref it holds goes with it.
  const lost = git(target, ['rev-list', '-n', '1', '--all', '--not', '--remotes']);
  if (lost.status !== 0) return fail(`git rev-list: ${lost.stderr.trim()}`);
  return lost.stdout.trim() ? fail(`commit ${lost.stdout.trim()} is on no remote-tracking branch`) : ok('every commit is on a remote-tracking branch');
}

function unprotected(target, found, roots) {
  if (found) return fail(`${found} protects it`);
  const top = [roots.project, roots.state, roots.archonWorkspace, ...roots.worktrees, roots.claudeTemp].filter((r) => r && inside(target, r))
    .sort((a, b) => a.length - b.length)[0];
  for (let p = path.dirname(target); top && inside(p, top); p = path.dirname(p)) {
    if (fs.existsSync(path.join(p, '.hb-keep'))) return fail(`${path.join(p, '.hb-keep')} protects it`);
    if (p === top) break;
  }
  return ok('no .hb-keep in it or above it');
}

// Linux start time of a running process as text (field 22 of /proc/<pid>/stat); null when it ended or is a zombie.
function startTime(pid, procFolder) {
  try {
    const stat = fs.readFileSync(path.join(procFolder, String(pid), 'stat'), 'utf8');
    const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
    return fields[0] === 'Z' || fields[0] === 'X' ? null : fields[19] ?? null;
  } catch { return null; }
}

// Returns { proofs, failed, bytes? } for one proposal; failed is the first failing proof's name or 'gone'.
export function prove(p, evidence, roots, { now = Date.now(), procFolder = '/proc' } = {}) {
  if (p.kind === 'process') {
    const pid = Number(p.target);
    if (evidence.processes?.unavailable) return { failed: 'running', detail: evidence.processes.unavailable };
    const recorded = (evidence.processes ?? []).find((e) => Number(e.pid) === pid);
    if (!fs.existsSync(procFolder)) return { failed: 'running', detail: `${procFolder} is missing` };
    const live = Number.isInteger(pid) && pid > 0 ? startTime(pid, procFolder) : null;
    if (!recorded || live === null || String(recorded.startTime) !== live) {
      return { failed: 'gone', detail: !recorded ? 'pid not in evidence.json' : live === null ? 'process ended' : `start time ${live}, evidence ${recorded.startTime}` };
    }
    return { proofs: { running: ok(`pid ${pid} runs with start time ${live}`) } };
  }
  if (LEDGER[p.kind]) {
    const listed = (evidence[LEDGER[p.kind]] ?? []).some((e) => { const id = e?.id ?? e?.tasks?.join('+'); return id != null && String(id) === String(p.target); });
    return listed ? { proofs: { listed: ok(`${p.target} is in evidence.json ${LEDGER[p.kind]}`) } } : { failed: 'gone', detail: `${p.target} is not in evidence.json ${LEDGER[p.kind]}` };
  }
  const abs = path.resolve(roots.project, String(p.target));
  let st;
  try { st = fs.lstatSync(abs); } catch { return { failed: 'gone', detail: `${abs} does not exist` }; }
  const target = placeOf(abs);
  const proofs = {};
  let w;
  const steps = {
    attribution: () => attribution(target, roots),
    quiet: () => { w = walk(target, now); return w.recent ? fail(`${w.recent} changed within its window`) : ok('nothing changed in 24 h (1 h for git temp files)'); },
    idle: () => idle(target, procFolder),
    'git-safe': () => gitSafe(target, st.isDirectory(), w.checkouts),
    unprotected: () => unprotected(target, w.keep, roots),
  };
  for (const name of PATH_PROOFS) {
    proofs[name] = steps[name]();
    if (!proofs[name].ok) return { failed: name, detail: proofs[name].detail };
  }
  return { proofs, bytes: w.bytes };
}

const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));

export function guard(artifacts, options = {}) {
  const evidence = readJson(path.join(artifacts, 'evidence.json'));
  const draft = readJson(path.join(artifacts, 'draft-proposals.json'));
  const list = Array.isArray(draft) ? draft : draft.proposals;
  if (!Array.isArray(list)) throw new Error('maintain-guard: draft-proposals.json holds no proposals list');
  const roots = options.roots ?? rootsOf(evidence, options.cwd);
  const kept = [];
  const dropped = [];
  for (const p of list) {
    const missing = ['kind', 'target', 'apply'].find((f) => p?.[f] === undefined || p[f] === null || p[f] === '');
    if (missing) { dropped.push({ kind: p?.kind ?? null, target: p?.target ?? null, reason: 'malformed', detail: `no ${missing}` }); continue; }
    const r = prove(p, evidence, roots, options);
    if (r.failed) { dropped.push({ kind: p.kind, target: p.target, reason: r.failed, detail: r.detail }); continue; }
    const tier = tierOf(p.kind);
    const entry = { kind: p.kind, tier, batch: tier !== 'judgment', target: p.target, apply: p.apply,
      reason: p.reason || `every proof passed: ${Object.keys(r.proofs).join(', ')}` };
    if (isPathKind(p.kind)) entry.bytes = r.bytes;
    entry.proofs = r.proofs;
    kept.push(entry);
  }
  const result = { kept, dropped };
  fs.writeFileSync(path.join(artifacts, 'proposals.json'), `${JSON.stringify(result, null, 2)}\n`);
  return result;
}

// Returns the list of problems in proposals.json, each naming the entry and the field.
export function check(artifacts) {
  let doc;
  try { doc = readJson(path.join(artifacts, 'proposals.json')); } catch (e) { return [`proposals.json: ${e.message}`]; }
  const problems = [];
  if (!Array.isArray(doc.kept)) problems.push('proposals.json: kept is not a list');
  if (!Array.isArray(doc.dropped)) problems.push('proposals.json: dropped is not a list');
  (Array.isArray(doc.kept) ? doc.kept : []).forEach((e, i) => {
    const at = `kept[${i}]${e?.target !== undefined ? ` (${e.target})` : ''}`;
    const need = ['kind', 'tier', 'target', 'apply', 'reason', 'proofs'];
    if (e && isPathKind(e.kind)) need.push('bytes');
    for (const f of need) if (e?.[f] === undefined || e[f] === null || e[f] === '') problems.push(`${at}: missing ${f}`);
    if (e && typeof e.batch !== 'boolean') problems.push(`${at}: batch is not true or false`);
    if (e?.tier && e.tier !== tierOf(e.kind)) problems.push(`${at}: tier ${e.tier} differs from ${tierOf(e.kind)} for kind ${e.kind}`);
    if (e?.tier === 'judgment' && e.batch === true) problems.push(`${at}: batch is true on a judgment entry`);
  });
  (Array.isArray(doc.dropped) ? doc.dropped : []).forEach((e, i) => {
    for (const f of ['target', 'reason']) if (e?.[f] === undefined || e[f] === '') problems.push(`dropped[${i}]: missing ${f}`);
  });
  return problems;
}

if (process.argv[1] && real(process.argv[1]) === real(fileURLToPath(import.meta.url))) {
  const [command, artifacts] = process.argv.slice(2);
  if (!['guard', 'check'].includes(command) || !artifacts) {
    console.error('usage: maintain-guard.mjs guard|check <artifacts>');
    process.exit(2);
  }
  try {
    if (command === 'guard') {
      const { kept, dropped } = guard(artifacts);
      console.log(`maintain-guard: kept ${kept.length}, dropped ${dropped.length}`);
    } else {
      const problems = check(artifacts);
      for (const p of problems) console.error(`maintain-guard check: ${p}`);
      if (problems.length) process.exit(1);
      console.log('maintain-guard check: proposals.json is valid');
    }
  } catch (e) {
    console.error(e.message);
    process.exit(1);
  }
}
