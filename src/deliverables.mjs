// What a run makes for the project to keep (DH-1635). A step lists files in <artifacts>/deliverables.json; after a final
// run hb copies each declared artifact into the main checkout under hb-deliverables/<task>/<run>/files/, checks its
// sha256 and writes a manifest beside it. Files the run committed (`project` entries) are recorded, not copied. Never
// throws to its caller and never changes a run's verdict.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { taskIdOf } from './suggestions.mjs';
import { bareFileName, exists, git, readJson, run, writeJsonAtomic } from './util.mjs';

export const DECLARATION = 'deliverables.json';
export const FOLDER = 'hb-deliverables';
const KEPT = ['preserved', 'in-project'];
const RECOVERY = {
  missing: () => 'the run did not write this file; start a new run of the task to make it',
  unsafe: () => "correct the step's declaration in a new run; a re-check of this run gives the same result",
  conflict: (r) => `move ${r.location} aside, then run hb run --check ${r.run}`,
  failed: (r) => `hb could not keep this file (${r.error}); fix that cause, then run hb run --check ${r.run}`,
};

const sha256 = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');
const lstat = (p) => { try { return fs.lstatSync(p); } catch (e) { if (e.code === 'ENOENT' || e.code === 'ENOTDIR') return null; throw e; } };
const posix = (p) => p.split(path.sep).join('/');

// The main checkout, never a linked worktree: the parent of the common git directory, as engineUsed reads it.
function mainCheckout(project) {
  const common = git(project, 'rev-parse', '--path-format=absolute', '--git-common-dir');
  return common.ok ? path.dirname(common.stdout.trim()) : path.resolve(project);
}

// [{ path, source }], or null when the declaration is malformed.
function entriesOf(text) {
  let d;
  try { d = JSON.parse(text); } catch { return null; }
  if (!d || typeof d !== 'object' || Array.isArray(d) || Object.keys(d).some((k) => k !== 'files' && k !== 'project')) return null;
  const list = (key) => (key in d ? d[key] : []);
  if (![list('files'), list('project')].every((l) => Array.isArray(l) && l.every((e) => typeof e === 'string'))) return null;
  const entries = [...list('files').map((p) => ({ path: p, source: 'artifact' })), ...list('project').map((p) => ({ path: p, source: 'project' }))];
  return entries.length ? entries : null;
}

const relative = (p) => p !== '' && !p.includes('\0') && !path.isAbsolute(p) && !path.win32.isAbsolute(p) && !p.split(/[\\/]/).includes('..');

// The artifact's bytes, or its status. Every component is checked, so a linked folder cannot bring in a file from outside.
function artifactBytes(artifacts, rel) {
  let at = artifacts;
  for (const part of path.normalize(rel).split(path.sep).filter((s) => s && s !== '.')) {
    at = path.join(at, part);
    const st = lstat(at);
    if (!st) return { status: 'missing' };
    if (st.isSymbolicLink()) return { status: 'unsafe' };
  }
  return lstat(at).isFile() ? { bytes: fs.readFileSync(at) } : { status: 'unsafe' };
}

// Copies bytes to dest once; an existing different file stays as it is.
function keep(bytes, dest) {
  const st = lstat(dest);
  if (st) return st.isFile() && sha256(fs.readFileSync(dest)) === sha256(bytes) ? 'preserved' : 'conflict';
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const tmp = `${dest}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  try {
    fs.writeFileSync(tmp, bytes, { flag: 'wx' });
    if (sha256(fs.readFileSync(tmp)) !== sha256(bytes)) throw new Error('the copy does not match its source');
    fs.renameSync(tmp, dest);
  } finally { fs.rmSync(tmp, { force: true }); }
  return 'preserved';
}

// A file committed at the end of the run's branch: its sha256, or its status.
function committed(checkout, ref, rel) {
  if (!ref || !git(checkout, 'rev-parse', '-q', '--verify', `${ref}^{commit}`).ok) return { status: 'missing', gone: true };
  const listed = git(checkout, '--literal-pathspecs', 'ls-tree', '-z', ref, '--', rel);
  const want = posix(path.normalize(rel));
  const entry = listed.stdout.split('\0').map((l) => l.match(/^(\d+) (\w+) ([0-9a-f]+)\t(.*)$/s)).find((m) => m && m[4] === want);
  if (!entry) return { status: 'missing' };
  if (!['100644', '100755'].includes(entry[1])) return { status: 'unsafe' };
  return { sha256: sha256(run('git', ['cat-file', 'blob', entry[3]], { cwd: checkout, encoding: 'buffer' }).stdout) };
}

function itemOf(entry, ctx) {
  const base = { path: entry.path, source: entry.source };
  const out = (status, location = null, sum = null, error) => {
    const item = { ...base, status, location, sha256: sum, ...(error && { error }) };
    return KEPT.includes(status) ? item : { ...item, recovery: RECOVERY[status]({ location, run: ctx.run, error }) };
  };
  try {
    if (!relative(entry.path)) return out('unsafe');
    if (entry.source === 'project') {
      const found = committed(ctx.checkout, ctx.ref, entry.path);
      // A branch removed after an earlier check keeps that check's result.
      const before = found.gone && ctx.prior.find((i) => i.source === 'project' && i.path === entry.path && i.status === 'in-project');
      if (before) return before;
      return found.status ? out(found.status) : out('in-project', posix(path.normalize(entry.path)), found.sha256);
    }
    const src = artifactBytes(ctx.artifacts, entry.path);
    if (src.status) return out(src.status);
    const dest = path.join(ctx.dir, 'files', entry.path);
    return out(keep(src.bytes, dest), posix(path.relative(ctx.checkout, dest)), sha256(src.bytes));
  } catch (e) {
    return out('failed', null, null, String(e.message).split('\n')[0]);
  }
}

// null when the run has no task or no declaration; otherwise { run, task, status, items, manifest }, where status is
// `complete` when every item is preserved or in-project. A run whose artifacts folder is gone gives its manifest's result.
export function preserveDeliverables(record, { project = record?.workingPath } = {}) {
  const task = taskIdOf(record);
  if (!task || !bareFileName(record?.run) || !project) return null;
  const { run: runId } = record;
  let manifest = null;
  try {
    const checkout = mainCheckout(project);
    const dir = path.join(checkout, FOLDER, task, runId);
    const file = path.join(dir, 'manifest.json');
    manifest = posix(path.relative(checkout, file));
    let prior = null;
    try { prior = readJson(file, null); } catch { /* an unreadable manifest is written again */ }
    const result = (m) => m && { ...m, manifest };
    if (!record.artifacts || !exists(record.artifacts)) return result(prior);
    const declaration = path.join(record.artifacts, DECLARATION);
    if (!lstat(declaration)) return null;
    const ignore = path.join(checkout, FOLDER, '.gitignore');
    if (!exists(ignore)) {
      fs.mkdirSync(path.dirname(ignore), { recursive: true });
      try { fs.writeFileSync(ignore, '*\n', { flag: 'wx' }); } catch (e) { if (e.code !== 'EEXIST') throw e; }
    }
    const entries = lstat(declaration).isFile() ? entriesOf(fs.readFileSync(declaration, 'utf8')) : null;
    const ctx = { run: runId, checkout, dir, artifacts: record.artifacts, ref: record.provenance?.branch ?? null, prior: Array.isArray(prior?.items) ? prior.items : [] };
    const items = entries ? entries.map((e) => itemOf(e, ctx))
      : [{ path: DECLARATION, source: 'artifact', status: 'unsafe', location: null, sha256: null, recovery: RECOVERY.unsafe() }];
    const next = { run: runId, task, status: items.every((i) => KEPT.includes(i.status)) ? 'complete' : 'incomplete', items };
    if (JSON.stringify(prior) !== JSON.stringify(next)) { fs.mkdirSync(dir, { recursive: true }); writeJsonAtomic(file, next); }
    return result(next);
  } catch (e) {
    const error = String(e.message).split('\n')[0];
    return { run: runId, task, status: 'incomplete', manifest: null,
      items: [{ path: DECLARATION, source: 'artifact', status: 'failed', location: null, sha256: null, error, recovery: RECOVERY.failed({ run: runId, error }) }] };
  }
}
